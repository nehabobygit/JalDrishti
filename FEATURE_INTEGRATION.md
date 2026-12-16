# Feature handoffs

Each row names a sidebar panel under `app/src/features/<folder>/index.jsx`. Open `#workspace/<folder>` to test that panel directly. The landing page uses the same IDs for its concept previews. Replace the default fixture at its TODO with a local adapter. Pass Panel a model containing description, rows of label/value pairs and actions, or null for empty results. Replace disabled controls with handlers only when connected. Use select({name, at: [longitude, latitude]}) for focus and mapRef.current for MapLibre. Wait for style load, namespace new layer IDs and remove listeners on unmount.

| Folder | Future inputs | Expected display or output |
|---|---|---|
| network | nodes.csv, pipes.csv, sensors.csv | Spatial graph, connectivity and healthy pressure checks, GeoJSON for network source |
| monitor | CSV or Velxio ESP32 serial, optional MQTT | Q0 L/s, P1–P3 head in metres, expected curves, missing channels |
| detection | Healthy baseline and observed samples | Residuals, persistence, reason and normal, suspected, review or insufficient state |
| location | Working pressure channels and signatures | Best and alternate zones, distances, uncertainty, saved prediction before reveal |
| impact | Valid flagged intervals, healthy and candidate node heads | Unexplained litres, gaps and distinct affected nodes |
| queue | Independent incidents over one common window | Ordered inspection scores, reasons and deferred cases |
| scenario | Private WNTR inputs, refill timing, noise and junction events | Opaque runs, separate truth, healthy twin and candidate library |
| evaluation | Frozen predictions and revealed answers across 12 runs | Flow-only comparison, false alarms, hits, zone accuracy, delay, litre error and queue agreement |

The bottom Replay component in Workspace.jsx is a visual clock. Future integration should lift run and step state into the shell, reset results between runs and pass each module the same sample. Example Python JSON payload

```json
{"run":"r17","step":6,"flow_lps":12.5,"head_m":[28.4,null,26.3]}
```

Each step represents five supply minutes. Preserve nulls, mark gaps and deduplicate by run and step. Keep truth.csv outside the browser and detector. The scenario preview is illustrative and has no access control. Isolate simulator controls before blind testing.
