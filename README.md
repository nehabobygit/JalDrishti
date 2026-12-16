# JalDrishti

A browser-based water distribution digital twin prototype for Bengaluru, Karnataka (using a representative simulated neighbourhood network anchored to the Kengeri study tileset). Use Node 22.18+ and a WebGL 2 browser. From the repository root run

```sh
cd app
npm ci --legacy-peer-deps
npm run dev
```

Open the URL Vite prints. Run `npm run build` inside app for a static dist directory. Serve over HTTP at the domain root. No API keys or Python services are required. Optional app/.env.example defines the same-origin tiles path.

The site opens on a conceptual neighbourhood illustration. Select **Tank refill** or **Hidden leak** to compare the two examples. **Explore platform** leads to feature previews. The embedded map at `#map-view` uses cooperative gestures so the page can scroll. **Open workspace** links to `#workspace`, and `#workspace/queue` opens the inspection queue directly. Use **Home** to return to the introduction.

In the full map, drag to pan, right-drag to rotate or tilt, scroll to zoom. Use the layers icon for terrain and inspection overlays. Select a sensor to focus it. On small screens open the menu for analysis previews. The timeline only animates the supply minute. Readings and individual analysis panels are independent examples.

## Data and limits

Local vector tiles at zoom 14, x 11717–11718 and y 7598–7599, from [OpenFreeMap](https://tiles.openfreemap.org/planet/20261214_190122_pt/14/11718/7598.pbf), OpenMapTiles schema, © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under ODbL. Place anchors come from these tiles. Coverage ends around the study area. Buildings use a visual minimum of 8 m. Optional [AWS Terrain Tiles](https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/2929/1899.png) provide coarse relief.

All hydraulic assets and incidents are illustrative. The demo cannot verify leaks, savings or underground routes. See [feature handoffs](FEATURE_INTEGRATION.md) and [architecture](PROJECT_CONTEXT.md).
