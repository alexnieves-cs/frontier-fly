#!/usr/bin/env bash
# Fly every exported .plan in a directory on a fresh autopilot SITL and collect the reports.
#
#   PX4_BUILD=/path/to/PX4-Autopilot/build/px4_sitl_default \
#     scripts/px4/run-check.sh PLAN_DIR OUT_DIR [sih|bridge]
#   ARDUPILOT_BUILD=/path/to/ardupilot-sitl \
#     scripts/px4/run-check.sh PLAN_DIR OUT_DIR [ardupilot|ardupilot-bridge]
#
# sih:              PX4's built-in simulator (SIH, airframe 10040) flies the vehicle.
# bridge:           PX4 waits for an external simulator on TCP 4560 (airframe 10016,
#                   generic quad) and frontier-fly's own physics flies it, headless,
#                   through `frontier-fly autopilot --firmware px4`.
# ardupilot:        ArduCopter SITL with its own built-in quad model.
# ardupilot-bridge: ArduCopter SITL with --model JSON, and frontier-fly's physics
#                   through `frontier-fly autopilot --firmware ardupilot`.
#
# ARDUPILOT_BUILD holds bin/arducopter and ArduPilot's copter.parm (its
# Tools/autotest/default_params/copter.parm), as .github/workflows/px4.yml packs it.
#
# Each plan gets a new autopilot instance in an empty working directory, so no
# parameter or mission state carries over between plans.
set -uo pipefail

PLAN_DIR=${1:?plan directory}
OUT_DIR=${2:?output directory}
MODE=${3:-sih}
SPEED=${PX4_SIM_SPEED_FACTOR:-1}
case "$MODE" in
  sih | bridge) : "${PX4_BUILD:?set PX4_BUILD to the px4_sitl_default build directory}"; AUTOPILOT=px4 ;;
  ardupilot | ardupilot-bridge) : "${ARDUPILOT_BUILD:?set ARDUPILOT_BUILD to the folder with bin/arducopter and copter.parm}"; AUTOPILOT=ardupilot ;;
  *) echo "unknown mode $MODE: sih, bridge, ardupilot or ardupilot-bridge" >&2; exit 2 ;;
esac
PY=${PYTHON:-python3}
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
CLI=("$ROOT/node_modules/.bin/vite-node" "$ROOT/scripts/cli/bin.ts" --)

mkdir -p "$OUT_DIR"
OUT_DIR=$(cd "$OUT_DIR" && pwd)
status=0

# Autopilot SITL on a shared CI runner sometimes refuses to take off for reasons that have nothing to
# do with the plan: its simulated baro, compass or battery driver stalls during startup, so the
# preflight checks never pass ("No valid data from Baro/Compass", "Battery unhealthy"). A plan
# whose vehicle never armed is flown again on a fresh autopilot, up to LAUNCH_ATTEMPTS times in all.
# Anything that happens after arming counts as the result: a flight is never re-flown.
LAUNCH_ATTEMPTS=${PX4_LAUNCH_ATTEMPTS:-3}
# ArduPilot's ground-station link. Not 14550: PX4 SITL sends its own ground-station stream there, so a
# PX4 check running beside an ArduPilot one would talk to the wrong autopilot.
AP_GCS_PORT=${ARDUPILOT_GCS_PORT:-14551}

# stop PID: SIGTERM, then SIGKILL if it is still there after 3 s. ArduPilot SITL on --model JSON
# waits inside its physics read for a reply and only checks for a signal between frames, so once
# frontier-fly has gone it never sees SIGTERM.
stop() {
  local pid=$1 i
  kill "$pid" 2>/dev/null || return 0
  for i in 1 2 3 4 5 6; do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  kill -KILL "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
}

# fly PLAN ID: one autopilot instance, one flight. Exit status is the flight check's.
fly() {
  local plan=$1 id=$2 work sim_pid="" autostart ap_pid rc model home
  work=$(mktemp -d)
  case "$MODE" in
    bridge | ardupilot-bridge)
      "${CLI[@]}" autopilot --firmware "$AUTOPILOT" --plan "$plan" --speed "$SPEED" \
        --truth "$OUT_DIR/$id.truth.json" > "$OUT_DIR/$id.sim.log" 2>&1 &
      sim_pid=$!
      ;;
  esac
  if [ "$AUTOPILOT" = px4 ]; then
    [ "$MODE" = bridge ] && autostart=10016 || autostart=10040
    # SIH starts at SIH_LOC_LAT0/LON0, which PX4 1.15 stores as integer 1e-7 degrees:
    # the PX4 SITL home (47.397742, 8.545594), where the export's "PX4 SITL home" preset pins the pad.
    (
      cp "$HERE/startup.sh" "$work/" && cd "$work" &&
        PX4_SYS_AUTOSTART=$autostart PX4_SIM_SPEED_FACTOR=$SPEED \
          PX4_HOME_LAT=473977420 PX4_HOME_LON=85455940 \
          exec "$PX4_BUILD/bin/px4" -d "$PX4_BUILD/etc" -s startup.sh > "$OUT_DIR/$id.$AUTOPILOT.log" 2>&1
    ) &
  else
    # ArduPilot takes its home from the command line: the plan's own pad (the ArduPilot SITL home preset).
    home=$("$PY" -c 'import json, sys; p = json.load(open(sys.argv[1]))["mission"]["plannedHomePosition"]; print(f"{p[0]},{p[1]},{p[2]},0")' "$plan")
    local defaults="$ARDUPILOT_BUILD/copter.parm,$ROOT/scripts/ardupilot/sitl.parm"
    if [ "$MODE" = ardupilot-bridge ]; then
      model=JSON
      defaults="$defaults,$ROOT/scripts/ardupilot/frontier-iris.parm"
      # Give frontier-fly a moment to bind UDP 9002 (ArduPilot would resend, but the log stays clean).
      sleep 3
    else
      model=quad
    fi
    (
      cd "$work" &&
        exec "$ARDUPILOT_BUILD/bin/arducopter" --model "$model" --speedup "$SPEED" --defaults "$defaults" \
          --home "$home" -I0 --serial0 "udpclient:127.0.0.1:$AP_GCS_PORT" > "$OUT_DIR/$id.$AUTOPILOT.log" 2>&1
    ) &
  fi
  ap_pid=$!
  local url=()
  [ "$AUTOPILOT" = ardupilot ] && url=(--url "udpin:127.0.0.1:$AP_GCS_PORT")
  "$PY" "$HERE/flight_check.py" "$plan" --meta "${plan%.plan}.meta.json" --speed "$SPEED" \
    --autopilot "$AUTOPILOT" "${url[@]}" --out "$OUT_DIR/$id.json"
  rc=$?
  stop "$ap_pid"
  [ -n "$sim_pid" ] && stop "$sim_pid"
  rm -rf "$work"
  return $rc
}

# True when the last flight of ID never got off the ground: no report (PX4 never became ready)
# or a report whose vehicle never armed.
never_armed() {
  [ ! -s "$OUT_DIR/$1.json" ] ||
    "$PY" -c 'import json, sys; sys.exit(0 if not json.load(open(sys.argv[1])).get("everArmed", True) else 1)' "$OUT_DIR/$1.json"
}

for plan in "$PLAN_DIR"/*.plan; do
  id=$(basename "$plan" .plan)
  attempt=1
  while true; do
    echo "=== $id ($MODE, speed x$SPEED, launch attempt $attempt)"
    rm -f "$OUT_DIR/$id.json"
    if fly "$plan" "$id"; then
      break
    fi
    echo "--- autopilot log, warnings and errors"
    grep -E "WARN|ERROR|PreArm|Fail" "$OUT_DIR/$id.$AUTOPILOT.log" | tail -40
    if [ "$attempt" -lt "$LAUNCH_ATTEMPTS" ] && never_armed "$id"; then
      echo "::warning title=$AUTOPILOT never armed ($id)::launch attempt $attempt never took off; flying it again on a fresh autopilot"
      cp "$OUT_DIR/$id.$AUTOPILOT.log" "$OUT_DIR/$id.$AUTOPILOT.attempt$attempt.log"
      attempt=$((attempt + 1))
      continue
    fi
    status=1
    break
  done
  # Keep the count in the report, so a flaky launch shows up even when the retry passed.
  [ -s "$OUT_DIR/$id.json" ] && "$PY" - "$OUT_DIR/$id.json" "$attempt" <<'PY'
import json, sys
path, attempts = sys.argv[1], int(sys.argv[2])
report = json.load(open(path))
report["launchAttempts"] = attempts
open(path, "w").write(json.dumps(report, indent=1) + "\n")
PY
done
exit $status
