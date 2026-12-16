# JalDrishti — Bengaluru Water Distribution Monitoring

A browser-based water distribution digital twin prototype for **Bengaluru, Karnataka** combining a modelled 9-zone citywide hydraulic network (`digital_twin/output/citywide-200ccc4e9834/`), historical BWSSB and SUEZ leakage references (`data/processed/`), and simulated ESP32/MQTT telemetry. Use Node 22.18+ and a WebGL 2 browser. From the repository root run

```sh
cd app
npm ci --legacy-peer-deps
npm run dev
```

Open the URL Vite prints. Run `npm run build` inside app for a static dist directory. Serve over HTTP at the domain root. No API keys or Python services are required. Optional app/.env.example defines the same-origin tiles path.

The site opens on a conceptual neighbourhood illustration. Select **Tank refill** or **Hidden leak** to compare the two examples. **Explore platform** leads to feature previews. The embedded map at `#map-view` uses cooperative gestures so the page can scroll. **Open workspace** links to `#workspace`, and `#workspace/queue` opens the inspection queue directly. Use **Home** to return to the introduction.

In the full map, drag to pan, right-drag to rotate or tilt, scroll to zoom. Use the layers icon for terrain and inspection overlays. Select a sensor to focus it. On small screens open the menu for analysis previews. The timeline only animates the supply minute. Readings and individual analysis panels are independent examples.

## Data and limits

Local vector tiles at zoom 14 (`x 11717–11718`, `y 7598–7599`) from [OpenFreeMap](https://tiles.openfreemap.org/planet/20261214_190122_pt/14/11718/7598.pbf) (`© OpenStreetMap contributors`, ODbL) cover only the Kengeri/SW corner of Bengaluru. Across the full 9-zone Bengaluru study (`717.21 km²`), offline map rendering uses the exported OpenStreetMap city boundary (`boundary.geojson`) and road corridor overlays (`road_corridors.geojson`) bundled inside `digital_twin/output/citywide-200ccc4e9834/`.

All hydraulic assets, pressures, flows, and simulated events are representative modelled outputs—not verified underground BWSSB pipeline locations, and not real-world field sensor readings. Historical BWSSB and SUEZ metrics in `data/processed/` are citywide / 4-subdivision historical aggregates. See [feature handoffs](FEATURE_INTEGRATION.md) and [architecture](PROJECT_CONTEXT.md).
