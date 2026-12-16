# Feature handoffs

Each row names a sidebar panel under `app/src/features/<folder>/index.jsx`. Open `#workspace/<folder>` to test that panel directly. The landing page uses the same IDs for its concept previews. Replace the default fixture at its TODO with a local adapter. Pass Panel a model containing description, rows of label/value pairs and actions, or null for empty results. Replace disabled controls with handlers only when connected. Use select({name, at: [longitude, latitude]}) for focus and mapRef.current for MapLibre. Wait for style load, namespace new layer IDs and remove listeners on unmount.

| Folder | Future inputs | Expected display or output |
|---|---|---|
| network | nodes.csv, pipes.csv, sensors.csv | Imported GeoJSON map, sensor markers, and reachability from Q0 over open pipes |
| monitor | CSV or Velxio ESP32 MQTT, optional healthy-reference CSV | Q0 L/s, P1–P3 head in metres, reference curves, missing channels |
| detection | Healthy baseline and observed samples | Residuals, persistence, reason and normal, suspected, review or insufficient state |
| location | Working pressure channels and signatures | Best and alternate zones, distances, uncertainty, saved prediction before reveal |
| impact | Valid flagged intervals, healthy and candidate node heads | Unexplained litres, gaps and distinct affected nodes |
| queue | Independent incidents over one common window | Ordered inspection scores, reasons and deferred cases |
| scenario | Private WNTR inputs, refill timing, noise and junction events | Opaque runs, separate truth, healthy twin and candidate library |
| evaluation | Frozen predictions and revealed answers across 12 runs | Flow-only comparison, false alarms, hits, zone accuracy, delay, litre error and queue agreement |

The bottom Replay component in Workspace.jsx owns the selected source and step state. CSV replay and live MQTT use the same sample shape. Import `data/healthy_reference.csv` in Sensor trends to draw the illustrative expected dashed curves; replace it with Member 2's healthy-run output for meaningful comparison. Reference points are matched on run step, with five supply minutes per step.

The ESP32 publishes readings to:

```text
jaldrishti/demo/2316d346bcf644a993dc/readings
```

Member 1 can publish its result to the corresponding `/analysis` topic using `integration.mqtt_client.publish_analysis(client, run, result)`. The JSON packet is correlated to the reading run and uses `status`, `zone`, `alternative`, `confidence`, `estimated_loss_litres`, `affected_nodes`, `priority_score`, `reason`, and optional `incidents`. The browser ignores retained or invalid packets and clears analysis when the run changes or the sensor feed goes stale. Example sensor JSON payload:

```json
{"run":"r17","step":6,"flow_lps":12.5,"head_m":[28.4,null,26.3]}
```

Each step represents five supply minutes. Preserve nulls, mark gaps and reject duplicate run/step readings. Keep truth.csv outside the browser and detector; the dashboard must request reveal only after the prediction is saved. The public MQTT broker is for synthetic demonstration data only and is not suitable for production or sensitive data. The local scenario fixtures are illustrative, not WNTR outputs.

The Network overview panel accepts the three Member 2 CSVs and replaces the example GeoJSON. Node coordinates are longitude/latitude in decimal degrees; pipe endpoints and sensor locations must reference node IDs. The `data/*_demo.csv` files are illustrative inputs for testing this importer, not verified infrastructure data.
