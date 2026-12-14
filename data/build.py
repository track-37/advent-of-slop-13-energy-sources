#!/usr/bin/env python3
"""Builds the static data files the page loads from public/data/.

Inputs (downloaded and cached in data/cache/, all public):
  - PUDL v2026.11.0 (CC-BY-4.0), cleaned EIA-860/923 data as Parquet:
      https://s3.us-west-2.amazonaws.com/pudl.catalyst.coop/v2026.11.0/
  - us-atlas v3 TopoJSON (ISC license, derived from Census cartographic boundaries):
      https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json
  - HIFLD NERC Regions polygons via the Harvard ARC GIS mirror (public domain,
      US Government work): https://harcags.harcresearch.org/arcgisserver/rest/services/Energy/NERC_Regions/MapServer/0

Outputs (committed):
  - public/data/plants.json  one record per operating plant in the lower 48 + DC
  - public/data/map.json     state outlines, nation outline, ERCOT + WECC footprints
  - public/data/meta.json    sources, as-of dates, record counts

Requires: python3 with pandas, pyarrow, shapely (tested with pandas 2.2/3.x,
pyarrow >= 19, shapely 2.x). Run from the repository root:

    python3 data/build.py
"""

from __future__ import annotations

import datetime as dt
import io
import json
import sys
import urllib.request
import zipfile
from collections import Counter
from pathlib import Path

import pandas as pd
import pyarrow.parquet as pq
from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache"
OUT = ROOT / "public" / "data"
PUDL_VERSION = "v2026.11.0"
PUDL_BASE = f"https://s3.us-west-2.amazonaws.com/pudl.catalyst.coop/{PUDL_VERSION}"
SOURCES = {
    "pudl": "https://s3.us-west-2.amazonaws.com/pudl.catalyst.coop/" + PUDL_VERSION + "/",
    "states": "https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json",
    "nerc": "https://harcags.harcresearch.org/arcgisserver/rest/services/Energy/NERC_Regions/MapServer/0",
}

# The 48 states + DC (2-letter codes). Alaska, Hawaii and territories are out.
LOWER_48 = {
    "AL", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "ID", "IL", "IN", "IA",
    "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
    "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC", "SD", "TN", "TX",
    "UT", "VT", "VA", "WA", "WV", "WI", "WY",
}

# NERC regions that map onto the three interconnections we draw.
# TRE is the ERCOT interconnection; WECC is the Western Interconnection;
# every other region (MRO, NPCC, RFC, SERC, SPP) is in the Eastern Interconnection.
GRID_OF_NERC = {"TRE": "ercot", "WECC": "west"}
WEST_FALLBACK_STATES = {"WA", "OR", "CA", "NV", "ID", "UT", "AZ", "MT", "WY", "NM"}

# us-atlas identifies states by name; the map keeps the postal abbreviation too.
# (The TopoJSON carries no FIPS ids, so filtering is by name.)
NAME_ABBR = {
    "Alabama": "AL", "Alaska": "AK", "Arizona": "AZ", "Arkansas": "AR", "California": "CA",
    "Colorado": "CO", "Connecticut": "CT", "Delaware": "DE", "District of Columbia": "DC",
    "Florida": "FL", "Georgia": "GA", "Hawaii": "HI", "Idaho": "ID", "Illinois": "IL",
    "Indiana": "IN", "Iowa": "IA", "Kansas": "KS", "Kentucky": "KY", "Louisiana": "LA",
    "Maine": "ME", "Maryland": "MD", "Massachusetts": "MA", "Michigan": "MI", "Minnesota": "MN",
    "Mississippi": "MS", "Missouri": "MO", "Montana": "MT", "Nebraska": "NE", "Nevada": "NV",
    "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM", "New York": "NY",
    "North Carolina": "NC", "North Dakota": "ND", "Ohio": "OH", "Oklahoma": "OK", "Oregon": "OR",
    "Pennsylvania": "PA", "Rhode Island": "RI", "South Carolina": "SC", "South Dakota": "SD",
    "Tennessee": "TN", "Texas": "TX", "Utah": "UT", "Vermont": "VT", "Virginia": "VA",
    "Washington": "WA", "West Virginia": "WV", "Wisconsin": "WI", "Wyoming": "WY",
    "American Samoa": "AS", "Guam": "GU", "Commonwealth of the Northern Mariana Islands": "MP",
    "Puerto Rico": "PR", "United States Virgin Islands": "VI",
}

# EIA-860 energy source codes -> display type. Order matters: first match wins.
# Prime movers are checked first (battery and pumped storage are defined by them).
COAL_CODES = {"BIT", "SUB", "LIG", "ANT", "WC", "RC", "PC"}
GAS_CODES = {"NG", "OG", "PG", "SGC", "BFG", "LFG"}
OIL_CODES = {"DFO", "RFO", "JF", "KER", "WO"}
BIOMASS_CODES = {"WDS", "WDL", "AB", "BLQ", "OBS", "OBL", "OBG", "MSW"}


def fetch(url: str, dest: Path) -> None:
    """Downloads `url` to `dest` unless it is already cached."""
    if dest.exists():
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"fetch {url}")
    with urllib.request.urlopen(url, timeout=300) as response:
        dest.write_bytes(response.read())


def pudl_table(name: str) -> pd.DataFrame:
    path = CACHE / f"{name}.parquet"
    fetch(f"{PUDL_BASE}/{name}.parquet", path)
    return pq.read_table(path).to_pandas()


# --------------------------------------------------------------------------
# Plants
# --------------------------------------------------------------------------

def plant_type(energy_source: str | None, prime_mover: str | None) -> str:
    """Maps one generator to its display type."""
    pm = prime_mover or ""
    code = energy_source or ""
    if pm == "BA" or code == "MWH":
        return "battery"
    if pm == "PS":
        return "pumped"
    if code == "SUN" or pm == "CP":
        return "solar"
    if code == "WND":
        return "wind"
    if code == "NUC":
        return "nuclear"
    if code == "GEO":
        return "geothermal"
    if code == "WAT":
        return "hydro"
    if code in COAL_CODES:
        return "coal"
    if code in GAS_CODES:
        return "gas"
    if code in OIL_CODES:
        return "oil"
    if code in BIOMASS_CODES:
        return "biomass"
    return "other"


# EIA AEO2026 (April 2026), "Levelized Costs of New Generation Resources":
# simple average of the 25 US supply regions for plants entering service in 2031,
# 2025 dollars per MWh, including tax credits where EIA models them.
# Public domain (work of the US federal government). Mirrored, with provenance,
# by Environment Dashboard: https://environmentdashboard.org/data/lcoe/eia-aeo-2026/new-plants-us
# Display type -> (cents per kWh, note). null = EIA models no such plant.
LCOE_CENTS_PER_KWH: dict[str, float | None] = {
    "solar": 5.83,
    "wind": 5.67,
    "hydro": 6.48,
    "pumped": 6.48,  # EIA models no pumped storage; hydro is the closest technology
    "nuclear": 8.78,  # "advanced nuclear", EIA's only nuclear line
    "geothermal": 4.04,
    "biomass": 8.45,
    "gas": 7.75,
    "oil": 17.26,  # combustion turbine, EIA's closest technology for oil-fired plants
    "battery": 15.26,  # levelized cost of *storage*, not generation
    "coal": None,  # EIA models no new coal plants
    "other": None,
}


def build_costs() -> tuple[dict[int, float], dict[int, float]]:
    """Plant id -> reported fuel cost in cents/kWh, and plant id -> generation MWh (2025)."""
    fuel = pudl_table("out_eia923__yearly_fuel_receipts_costs")
    generation = pudl_table("out_eia923__yearly_generation")
    monthly = pudl_table("out_eia923__monthly_generation")
    for table in (fuel, generation, monthly):
        table["report_date"] = pd.to_datetime(table["report_date"])
    year = max(fuel["report_date"].dt.year.max(), generation["report_date"].dt.year.max())
    fuel = fuel[fuel["report_date"].dt.year == year]
    generation = generation[generation["report_date"].dt.year == year]
    monthly = monthly[monthly["report_date"].dt.year == year]
    cost = fuel.groupby("plant_id_eia")["total_fuel_cost"].sum()
    # Some plants report fuel cost but not generator-level generation; the monthly
    # survey fills those in. Yearly wins where both exist.
    yearly_gen = generation.groupby("plant_id_eia")["net_generation_mwh"].sum()
    monthly_gen = monthly.groupby("plant_id_eia")["net_generation_mwh"].sum()
    # groupby.sum() turns an all-NaN group into 0.0, so pick explicitly.
    gen = yearly_gen.where(yearly_gen > 0, monthly_gen).fillna(0.0)
    both = cost.index.intersection(gen.index)
    reported = {
        int(pid): float(cost[pid] / gen[pid] / 10.0)  # $/MWh -> cents/kWh
        for pid in both
        if gen[pid] > 0 and cost[pid] > 0
    }
    return reported, {int(pid): float(gen[pid]) for pid in gen.index if gen[pid] > 0}


def cost_fields(plant_id: int, kind: str, reported: dict[int, float]) -> dict:
    """The cost stat for one plant: reported fuel cost where EIA-923 has it, else an estimate."""
    if plant_id in reported:
        return {"c": round(reported[plant_id], 2), "ck": "reported"}
    lcoe = LCOE_CENTS_PER_KWH.get(kind)
    if lcoe is None:
        return {"c": None, "ck": None}
    return {"c": lcoe, "ck": "estimate"}


def build_plants() -> tuple[list[dict], dict]:
    generators = pudl_table("out_eia__yearly_generators")
    plants_scd = pudl_table("core_eia860__scd_plants")
    generators["report_date"] = pd.to_datetime(generators["report_date"])
    as_of = generators["report_date"].max()

    # The freshest annual snapshot already merges EIA-860M monthly updates.
    fleet = generators[generators["report_date"] == as_of]
    fleet = fleet[fleet["operational_status"] == "existing"]
    fleet = fleet[fleet["state"].isin(LOWER_48)]
    fleet = fleet[fleet["latitude"].notna() & fleet["longitude"].notna()]

    # NERC region per plant, from the newest plant record that has one.
    plants_scd = plants_scd.sort_values("report_date")
    nerc = plants_scd[plants_scd["nerc_region"].notna()].groupby("plant_id_eia")["nerc_region"].last()

    fleet = fleet.copy()
    fleet["type"] = [
        plant_type(code, pm) for code, pm in zip(fleet["energy_source_code_1"], fleet["prime_mover_code"])
    ]
    fleet["capacity_mw"] = fleet["capacity_mw"].fillna(0.0)
    fleet["operating"] = pd.to_datetime(fleet["generator_operating_date"], errors="coerce")

    reported_cost, _ = build_costs()

    records: list[dict] = []
    skipped_no_capacity = 0
    for plant_id, group in fleet.groupby("plant_id_eia"):
        capacity = float(group["capacity_mw"].sum())
        if capacity <= 0:
            skipped_no_capacity += 1
            continue
        head = group.iloc[0]
        # Dominant type: the one carrying the most nameplate capacity.
        by_type = group.groupby("type")["capacity_mw"].sum()
        kind = str(by_type.idxmax())
        online = group["operating"].min()
        utility = group["utility_name_eia"].dropna()
        utility_name = str(utility.mode().iloc[0]) if len(utility) else ""
        state = str(head["state"])
        region = nerc.get(plant_id)
        if isinstance(region, str) and region in GRID_OF_NERC:
            grid = GRID_OF_NERC[region]
        elif state == "TX":
            grid = "ercot"
        elif state in WEST_FALLBACK_STATES:
            grid = "west"
        else:
            grid = "east"
        records.append(
            {
                "id": int(plant_id),
                "n": str(head["plant_name_eia"] or "Unnamed plant"),
                "t": kind,
                "mw": round(capacity, 1),
                "y": int(online.year) if pd.notna(online) else None,
                "m": int(online.month) if pd.notna(online) else None,
                "lat": round(float(head["latitude"]), 4),
                "lon": round(float(head["longitude"]), 4),
                "st": state,
                "u": utility_name,
                "g": grid,
                **cost_fields(plant_id, kind, reported_cost),
            }
        )

    records.sort(key=lambda r: r["id"])
    stats = {
        "asOf": str(as_of.date()),
        "pudlVersion": PUDL_VERSION,
        "plants": len(records),
        "generators": int(len(fleet)),
        "nameplateGw": round(sum(r["mw"] for r in records) / 1000, 1),
        "skippedNoCapacity": skipped_no_capacity,
        "reportedCostPlants": sum(1 for r in records if r.get("ck") == "reported"),
        "byType": dict(Counter(r["t"] for r in records)),
        "byGrid": dict(Counter(r["g"] for r in records)),
    }
    return records, stats


# --------------------------------------------------------------------------
# Map geometry
# --------------------------------------------------------------------------

def decode_topojson(topo: dict, object_name: str):
    """Decodes a TopoJSON object into shapely geometries (pure Python)."""
    transform = topo.get("transform")
    arcs = topo["arcs"]
    cache: dict[int, list[tuple[float, float]]] = {}

    def arc_points(index: int) -> list[tuple[float, float]]:
        key = index
        reverse = key < 0
        if reverse:
            key = ~key
        if key not in cache:
            x = y = 0.0
            points = []
            for dx, dy in arcs[key]:
                x += dx
                y += dy
                if transform:
                    points.append(
                        (x * transform["scale"][0] + transform["translate"][0],
                         y * transform["scale"][1] + transform["translate"][1])
                    )
                else:
                    points.append((x, y))
            cache[key] = points
        points = cache[key]
        return points[::-1] if reverse else points

    def ring(arc_indexes: list[int]) -> list[tuple[float, float]]:
        points: list[tuple[float, float]] = []
        for arc_index in arc_indexes:
            part = arc_points(arc_index)
            points.extend(part[1:] if points else part)
        return points

    def geometry(node: dict):
        kind = node["type"]
        if kind == "GeometryCollection":
            return [geometry(child) for child in node["geometries"]]
        if kind == "Polygon":
            return Polygon(ring(node["arcs"][0]), [ring(r) for r in node["arcs"][1:]])
        if kind == "MultiPolygon":
            return MultiPolygon([Polygon(ring(poly[0]), [ring(r) for r in poly[1:]]) for poly in node["arcs"]])
        raise ValueError(f"unexpected geometry {kind}")

    return geometry(topo["objects"][object_name])


def flatten_rings(geometry) -> list[list[list[float]]]:
    """Shapely geometry -> list of polygons, each a list of flat [x, y, ...] rings."""
    def ring(coords) -> list[float]:
        flat: list[float] = []
        for x, y in coords:
            flat.append(round(x, 4))
            flat.append(round(y, 4))
        return flat

    if geometry is None:
        return []
    if isinstance(geometry, Polygon):
        return [[ring(geometry.exterior.coords)] + [ring(r.coords) for r in geometry.interiors]]
    if isinstance(geometry, MultiPolygon):
        return [[ring(p.exterior.coords)] + [ring(r.coords) for r in p.interiors] for p in geometry.geoms]
    if isinstance(geometry, list):  # GeometryCollection decoded as a list
        out: list[list[list[float]]] = []
        for child in geometry:
            out.extend(flatten_rings(child))
        return out
    raise ValueError(f"unexpected geometry {type(geometry)}")


def simplify(geometry, tolerance: float):
    simplified = geometry.simplify(tolerance, preserve_topology=True)
    if simplified.is_empty:
        return None
    return simplified


def rings_flat(geometry) -> list[list[float]]:
    """All rings of a geometry as a flat list of [x, y, ...] rings."""
    out: list[list[float]] = []
    for polygon in flatten_rings(geometry):
        out.extend(polygon)
    return out


def build_map() -> dict:
    fetch(SOURCES["states"], CACHE / "states-10m.json")
    topo = json.loads((CACHE / "states-10m.json").read_text())
    states_geo = decode_topojson(topo, "states")

    # us-atlas 'states' is a GeometryCollection of one Polygon per state.
    kept: list[tuple[dict, Polygon]] = []
    for node, geometry in zip(topo["objects"]["states"].get("geometries", []), states_geo):
        properties = node.get("properties", {})
        name = properties.get("name", "")
        # Keep the 48 states + DC; drop Alaska, Hawaii and the territories.
        if NAME_ABBR.get(name) not in LOWER_48:
            continue
        if geometry is None:
            continue
        kept.append((properties, geometry))

    union = unary_union([geometry for _, geometry in kept])

    # NERC footprints: TRE (ERCOT) and WECC (Western), clipped to the lower 48.
    fetch(SOURCES["nerc"] + "/query?where=NERC%20IN%20(%27TRE%27,%27WECC%27)&outFields=NERC&f=geojson&outSR=4326",
          CACHE / "nerc-tre-wecc.geojson")
    nerc = json.loads((CACHE / "nerc-tre-wecc.geojson").read_text())
    footprints: dict[str, list] = {"ercot": [], "west": []}
    for feature in nerc["features"]:
        code = feature["properties"]["NERC"]
        key = "ercot" if code == "TRE" else "west"
        geometry = shape(feature["geometry"])
        clipped = geometry.intersection(union)
        clipped = simplify(clipped, 0.01)
        if clipped is not None:
            footprints[key].extend(rings_flat(clipped))

    states_out = []
    for properties, geometry in kept:
        name = properties.get("name", "")
        simplified = simplify(geometry, 0.008)
        if simplified is None:
            continue
        states_out.append(
            {
                "name": name,
                "abbr": NAME_ABBR.get(name, ""),
                "rings": rings_flat(simplified),
            }
        )

    # The lower-48 union doubles as the nation outline.
    nation = simplify(union, 0.01)
    bounds = nation.bounds

    return {
        "states": states_out,
        "nation": rings_flat(nation),
        "ercot": footprints["ercot"],
        "west": footprints["west"],
        "bounds": [round(v, 4) for v in bounds],
    }


# --------------------------------------------------------------------------
# Main
# --------------------------------------------------------------------------

def main() -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)

    print("building plants ...")
    plants, plant_stats = build_plants()
    print(f"  {plant_stats['plants']} plants, {plant_stats['nameplateGw']} GW")

    print("building map ...")
    map_data = build_map()
    print(f"  {len(map_data['states'])} states")

    # Sanity: every ring must be a flat list of finite numbers.
    def check(rings: list, where: str) -> None:
        for ring in rings:
            if not (isinstance(ring, list) and len(ring) >= 6 and len(ring) % 2 == 0
                    and all(isinstance(v, (int, float)) and v == v for v in ring)):
                raise ValueError(f"bad ring in {where}: {ring[:6]}")

    check(map_data["nation"], "nation")
    check(map_data["ercot"], "ercot")
    check(map_data["west"], "west")
    for state in map_data["states"]:
        check(state["rings"], f"state {state['abbr']}")

    meta = {
        "builtAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "plants": plant_stats,
        "sources": [
            {
                "name": "PUDL (Public Utility Data Liberation Project) v2026.11.0 — cleaned EIA Form 860 / 923 data",
                "url": SOURCES["pudl"],
                "license": "CC-BY-4.0 (data), underlying EIA data is U.S. Government work",
            },
            {
                "name": "us-atlas v3 — U.S. state boundaries (Census cartographic boundary files)",
                "url": SOURCES["states"],
                "license": "ISC",
            },
            {
                "name": "HIFLD NERC Regions polygons (via Harvard ARC GIS mirror)",
                "url": SOURCES["nerc"],
                "license": "U.S. Government work, public domain",
            },
            {
                "name": "EIA AEO2026 levelized costs of new generation (via Environment Dashboard mirror)",
                "url": "https://environmentdashboard.org/data/lcoe/eia-aeo-2026/new-plants-us",
                "license": "U.S. Government work, public domain",
            },
        ],
        "notes": [
            "Plants: EIA-860 'existing' (operating) generators with nameplate capacity >= 1 MW, aggregated to plant level; lower 48 states + DC only.",
            "Grid assignment: NERC region TRE -> ERCOT, WECC -> Western Interconnection, all other NERC regions -> Eastern Interconnection.",
            "ERCOT and WECC footprints are the HIFLD NERC regional-entity polygons, approximate.",
            "Cost stat 'reported': EIA-923 2025 delivered fuel cost divided by net generation (fuel-only, excludes capital and O&M); covers plants above the Schedule 2 thresholds that also report generator-level generation.",
            "Cost stat 'estimate': EIA AEO2026 levelized cost of new generation, simple average across 25 supply regions, 2025 dollars, including tax credits; a proxy for the cost of electricity, not a plant's own cost.",
        ],
    }

    (OUT / "plants.json").write_text(json.dumps({"asOf": plant_stats["asOf"], "plants": plants}, separators=(",", ":")))
    (OUT / "map.json").write_text(json.dumps(map_data, separators=(",", ":")))
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    print(f"wrote {OUT}/plants.json ({(OUT / 'plants.json').stat().st_size / 1e6:.2f} MB), "
          f"map.json ({(OUT / 'map.json').stat().st_size / 1e6:.2f} MB), meta.json")
    return 0


if __name__ == "__main__":
    sys.exit(main())