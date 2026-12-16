"""Optional MQTT subscriber adapter for the public EMQX demo topic."""

import json
import math
import re


TOPIC = "jaldrishti/demo/2316d346bcf644a993dc/readings"
ANALYSIS_TOPIC = TOPIC + "/analysis"


def decode_packet(payload):
    """Decode and validate the same JSON packet emitted by the ESP32."""
    try:
        packet = json.loads(payload if isinstance(payload, str) else payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None

    if not isinstance(packet, dict):
        return None
    if not isinstance(packet.get("run"), str) or not re.fullmatch(r"[a-zA-Z0-9][\w-]{0,39}", packet["run"]):
        return None
    step = packet.get("step")
    if isinstance(step, bool) or not isinstance(step, int) or not 0 <= step <= 0xffffffff:
        return None
    flow = packet.get("flow_lps")
    if flow is not None and (isinstance(flow, bool) or not isinstance(flow, (int, float))
                             or not math.isfinite(flow) or not 0 <= flow <= 20):
        return None
    heads = packet.get("head_m")
    if not isinstance(heads, list) or len(heads) != 3:
        return None
    if any(value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))
                                  or not math.isfinite(value) or not 0 <= value <= 40) for value in heads):
        return None
    return packet


def publish_analysis(client, run, result):
    """Publish a detector result correlated to its sensor run."""
    from .dashboard_adapter import adapt_analysis

    if not isinstance(run, str) or not re.fullmatch(r"[a-zA-Z0-9][\w-]{0,39}", run):
        raise ValueError("run must be a valid ID of at most 40 characters")
    packet = {"run": run, **adapt_analysis(result)}
    response = client.publish(ANALYSIS_TOPIC, json.dumps(packet, allow_nan=False), qos=0, retain=False)
    if getattr(response, "rc", 0) != 0:
        raise RuntimeError("MQTT analysis publish failed with code " + str(response.rc))
    return response
