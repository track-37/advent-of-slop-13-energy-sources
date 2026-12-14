# Energy sources

Made for [Advent of AI Slop](https://advent-of-slop.quesma.com), day 13: "Where do you get your
energy from? Visualize it!"

An interactive map of **every operating power plant in the lower 48 United States** — 14,527 of them,
1,401 GW of nameplate capacity — on the three great American grids: the Eastern Interconnection,
the Western Interconnection and ERCOT. Pan, zoom, hover.

- Every plant from EIA's census (Form 860) is on the map as a dot sized by nameplate capacity,
  coloured by fuel. Zoom in past ~2.5× and the dots cross-fade into small **animated icons**:
  spinning rotors for wind, a glint sweeping the panel for solar, smoke puffs for coal, a flickering
  flame for gas, orbiting electrons for nuclear, waves for hydro, steam for geothermal, a pulsing
  charge bar for batteries, swaying leaves for bioenergy, a bobbing droplet for oil.
- Hover a plant for its card: **how long it has been in service** (EIA-860 operating month/year),
  **its capacity**, and **the cost of its electricity per kWh** — plus who operates it. Click (or
  tap) to pin a card open, and its top-right pin button opens the location in OpenStreetMap.
- Cost is honest about itself: 657 plants show their **reported fuel cost** (EIA-923 2025 delivered
  fuel cost ÷ net generation; fuel only, not the full cost of power). The rest show EIA's
  **levelized cost of new build** for their technology (AEO2026), labelled as an estimate.
- Solar and wind appear as EIA's own official aggregates: one marker per solar *site* / wind
  *project*, because listing every panel and turbine would be noise.
- The interstate transmission backbone: every in-service HIFLD segment of 345 kV and above that
  crosses a state line (292 of them), hoverable for its end substations, owner and length — plus
  three hand-named HVDC ties (Pacific DC Intertie, Cross Sound Cable, Champlain Hudson Power
  Express), hover-only like the rest.
- Legend chips toggle: click a fuel or a grid to hide its plants. A plant's grid is whichever
  interconnection footprint it sits inside, so toggling a grid never hides plants far from it.

## Sources

All data is baked at build time into `public/data/*.json`; the page itself makes no network calls.
`data/build.py` regenerates everything from public sources:

- **Plants** — U.S. Energy Information Administration, Form EIA-860 (Annual Electric Generator
  Report), via the [PUDL project](https://catalyst.coop/pudl/) v2026.11.0
  (`out_eia__yearly_generators`, `core_eia860__scd_plants`), CC-BY-4.0; underlying EIA data is
  U.S. Government work. https://s3.us-west-2.amazonaws.com/pudl.catalyst.coop/v2026.11.0/
- **Reported fuel costs & generation** — EIA Form 923 via PUDL
  (`out_eia923__yearly_fuel_receipts_costs`, `out_eia923__yearly_generation`,
  `out_eia923__monthly_generation`).
- **Cost estimates** — EIA, *Levelized Costs of New Generation Resources in the Annual Energy
  Outlook 2026* (plants entering service 2031, 2025$/MWh, simple average of 25 supply regions),
  public domain; mirrored with provenance by
  [Environment Dashboard](https://environmentdashboard.org/data/lcoe/eia-aeo-2026/new-plants-us).
- **State boundaries** — us-atlas v3 (Census cartographic boundary files), ISC licence.
  https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json
- **Grid footprints** — HIFLD NERC Regions polygons (TRE = ERCOT, WECC = Western Interconnection),
  U.S. Government work, via the Harvard ARC GIS mirror.
  https://harcags.harcresearch.org/arcgisserver/rest/services/Energy/NERC_Regions/MapServer/0
- **Transmission lines** — HIFLD *Electric Power Transmission Lines*, last public version
  (the HIFLD Open portal closed in 2025), U.S. Government work, mirrored by PEDP.
  https://hifld.publicenvirodata.org/collections/hifld/datasets/transmission-lines-1
- **HVDC ties** — capacities from the operators / EIA; see the source string on each tie's card.

Known limits, also in `public/data/meta.json`: EIA-923 fuel costs only exist for plants above the
Schedule 2 thresholds that also report generation; LCOE figures describe *new-build* technology, not
each plant's own cost; HIFLD geometry is imagery-derived and approximate; grid footprints are the
NERC regional-entity polygons, which are representational.

## How it was made

- Model: Claude (Qwen 4 family via OpenCode), agent: OpenCode.
- Single-canvas TypeScript page (vite + tsc, no runtime dependencies); all icons are procedural
  canvas paths animated from a clock, no images.
- Data pipeline: `data/build.py` (python: pandas, pyarrow, shapely) downloads the sources above,
  joins plants → costs → grids, clips the grid footprints to the lower 48, filters the transmission
  lines to state-crossing 345 kV+ segments, and writes the JSON the page loads.
  Reproduce with `python3 data/build.py` (needs pandas, pyarrow, shapely).
- Tokens for the session, as of the final push: 112,720 in / 82,727 out / 83,099 reasoning /
  31,709,661 cache-read.

## Commands

```sh
pnpm install
pnpm dev      # http://localhost:5173/
pnpm build    # typecheck and build to dist/; must pass before a push
python3 data/build.py   # regenerate public/data from the sources above
```

## Publishing

Push to `main`. The page is at
https://track-37.github.io/advent-of-slop-13-energy-sources/.