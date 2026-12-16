# Project context

React 19 and Vite 7 power a public overview and a dedicated operator workspace. MapLibre GL JS 5 handles WebGL rendering from locally served files so the demo can run without internet after installation. No service calls or analytics run.

Under app/src, main.jsx switches between landing/Landing.jsx and Workspace.jsx by URL hash. featureRegistry.js provides the same feature IDs, titles and icons to both views. landing/Hero.jsx and landing/Story.jsx share an illustrative refill/leak choice. landing/Capabilities.jsx links each preview to its panel. The map loads near landing/MapPreview.jsx or when the workspace opens. Each view owns one instance at a time.

Workspace.jsx owns operator selection and the preview clock. map/Map.jsx owns one camera, layer switches and DOM markers. map/style.js defines sources, drawing order and layer groups. mock/network.js separates branch paths from the geographic base. mock/panels.json supplies static examples. Feature folders export a default React component, title and Lucide Icon. ui/Panel.jsx provides shared rows and expandable actions.

Use Inter, white surfaces, dark blue text, blue for pipes and pressure, teal for the inlet and amber for inspection overlays. Keep shared CSS in theme.css and landing styles under landing/. Scope feature styles locally. At 800px the rail becomes a menu. Preserve keyboard focus and the reduced-motion rule.

Work on a branch per feature. Keep adapters, tests and additional fixtures beside its index.jsx. Coordinate changes to shared contracts before merging. Check the build, small screens, missing sensor display, layer switches and reset behaviour. Never place secrets or hidden answers in public assets or VITE variables.
