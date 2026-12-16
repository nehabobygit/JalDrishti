# Phase 2 blind evaluator guide

Use the [fresh blind replay](evaluation/phase2-d82affa03f950fc8/blind_runs.json) and the [existing citywide sensor manifest](../output/citywide-200ccc4e9834/manifest.json) as detector inputs. Each replay record contains only an opaque `run`, a zero-based five-minute `step` and the same 36 `sensors` with numeric readings or `null`.

## Run the evaluation

1. Freeze the detection configuration and copy only the sensor-only replay file to the evaluator's detection job.
2. Save the predictions keyed by the unchanged opaque run ID. Record the predicted scenario, leak presence, zone, junction if available, onset, duration, discharge, lost litres, affected junctions and outage.
3. Join predictions to `truth.csv` in a separate evaluator process. Keep `truth.csv`, `private_scenarios.json` and seeds in the evaluator-only directory. The latter contains interval leakage and affected-junction evidence for diagnostics.
4. Report leak precision/recall and scenario confusion, zone/junction accuracy conditional on leak detection, onset/duration error in seconds, loss in litres, affected-node set overlap, and outage identification separately. For cases with zero true loss, report absolute volume error in litres. Treat `null` as missing and exclude step 12 from volume sums.

The solver-created truth is independent of the detection engine, production example schedules and published blind IDs. It shares the same simulated topology and reference leak priors. The scenarios include varied loads, event timings, durations and leak opening sizes, four non-leak controls and leakage in all nine zones. Some leak runs include a randomized outage. Fresh generation uses private randomness and opaque IDs. Sampled case parameters, seeds and truth are saved only to the evaluator root.

The evaluator uses the no-leak counterfactual with the same consumption schedule and source conditions. A service impact requires a crossing from at least 12 m to below 12 m. A five-minute interval starts at its reported step and ends before the next step. The terminal observation at minute 60 has no volume.

For a detector that accepts a single zone in the legacy format, pass the public samples, manifest sensor dictionary and a fixed zone code to `digital_twin.citywide.replay.project_zone`. It returns `flow_lps` for Q0 and `head_m` in P1–P3 order. Set the zones to evaluate before scoring, and join predictions to the private data afterward.

## Reproduce in the existing Docker image

Run these PowerShell commands from the repository root. Use the full Docker Desktop executable path if `docker` is unavailable on PATH.

```powershell
$repo = (Get-Location).Path
$image = 'jaldrishti-twin:citywide'
$common = @('run', '--rm', '--pull', 'never', '--platform', 'linux/amd64',
    '--network', 'none', '-e', 'OPENBLAS_NUM_THREADS=1', '-e', 'OMP_NUM_THREADS=1',
    '--mount', "type=bind,source=$repo,target=/workspace,readonly")

# Export byte-exact copies from the already-fetched integration commit.
$root = [string](New-Item -ItemType Directory -Force 'digital_twin/.runtime/phase2-sources').FullName
node -e 'const fs=require("fs"), cp=require("child_process"), path=require("path"); const rev="4f30399cc63c63d5d6ffe6e9e6ce987fbdb554d0"; for(const file of cp.execFileSync("git",["ls-tree","-r","--name-only",rev,"data/raw"],{encoding:"utf8"}).trim().split(/\r?\n/)){fs.writeFileSync(path.join(process.argv[1],path.basename(file)),cp.execFileSync("git",["show",rev+":"+file]));}' $root

$report = [string](New-Item -ItemType Directory -Force 'digital_twin/.runtime/phase2-generated').FullName
docker @common --mount "type=bind,source=$report,target=/reports" $image python -B -m digital_twin.validation audit --sources /workspace/digital_twin/.runtime/phase2-sources --output /reports --workers 3

docker @common $image python -B -m unittest discover -s digital_twin/tests/citywide -v
docker @common $image python -B -m unittest discover -s digital_twin/tests -v
docker @common $image python -B -m unittest digital_twin.validation.test_validation -v
# The exact frontend-geometry test needs Node.js and was also run on the host.
& './digital_twin/.venv/Scripts/python.exe' -B -m unittest discover -s digital_twin/tests -p test_network.py -v

$public = [string](New-Item -ItemType Directory -Force 'digital_twin/validation/evaluation').FullName
$private = [string](New-Item -ItemType Directory -Force (Join-Path $env:LOCALAPPDATA 'JalDrishti/PrivateEvaluator')).FullName
if ($private.StartsWith($repo, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Use an external evaluator directory' }
docker @common --mount "type=bind,source=$public,target=/replay" --mount "type=bind,source=$private,target=/evaluator" $image python -B -m digital_twin.validation evaluation --output /replay --private-root /evaluator --workers 2
```

Each invocation creates a new pair of directories named by the same randomly generated bundle ID. Record the ID printed by Docker and restrict Windows access to the evaluator folder under Local AppData. The script rejects an evaluator root inside the checkout or overlapping the public output. A host directory mounted under another container path should also be checked on the host, as shown above.
