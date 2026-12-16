import json
from pathlib import Path

# Load evaluation results
file = Path(__file__).parent / "evaluation/phase2-d82affa03f950fc8/evaluation_metrics.json"

with open(file) as f:
    data = json.load(f)

detector = data["combined_detector"]
metrics = detector["binary_metrics"]
cm = detector["confusion_matrix"]

print("\n========== JALDRISHTI BLIND EVALUATION ==========")

print("\nTotal Test Scenarios:", detector["total_runs"])
print("Actual Leaks:", cm["tp"] + cm["fn"])
print("Non-Leak Scenarios:", cm["tn"] + cm["fp"])

print("\n--- Classification Metrics ---")

print(f"Accuracy            : {metrics['accuracy']:.2%}")
print(f"Precision           : {metrics['precision']:.2%}")
print(f"Recall              : {metrics['recall']:.2%}")
print(f"F1 Score            : {metrics['f1']:.2%}")
print(f"Specificity         : {metrics['specificity']:.2%}")
print(f"False Positive Rate : {metrics['false_positive_rate']:.2%}")
print(f"False Negative Rate : {metrics['false_negative_rate']:.2%}")

print("\n--- Confusion Matrix ---")

print("                  Predicted Leak    Predicted Normal")
print(f"Actual Leak             {cm['tp']}                 {cm['fn']}")
print(f"Actual Normal           {cm['fp']}                 {cm['tn']}")

print("\n--- Sensor Outage Detection ---")

outage = detector["outage_metrics"]

print(f"Precision           : {outage['precision']:.2%}")
print(f"Recall              : {outage['recall']:.2%}")

print("\n--- Water Loss Estimation ---")

water = detector["water_loss_metrics"]

print(f"MAE                 : {water['end_to_end_leak_volume_mae_l']:.3f} L")
print(f"RMSE                : {water['end_to_end_leak_volume_rmse_l']:.3f} L")

print("\n================================================")