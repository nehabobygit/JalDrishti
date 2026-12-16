"""Generate a complete JalDrishti dataset bundle with one command."""

import argparse
from pathlib import Path

from .datasets import DEFAULT_OUTPUT, generate, validate_directories
from .network import SITE
from .references import REFERENCE_CSV


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT,
                        help="Destination for shareable bundles (default: digital_twin/output)")
    parser.add_argument("--truth-dir", type=Path, required=True,
                        help="Evaluator-owned destination outside the repository")
    parser.add_argument("--site", type=Path, default=SITE, help="Neighbourhood JSON configuration")
    parser.add_argument("--reference-csv", type=Path, default=REFERENCE_CSV, help="Combined water reference data")
    parser.add_argument("--profile", choices=("bengaluru", "legacy"), default="bengaluru",
                        help="Use local reference-based demand, or reproduce the previous model inputs")
    parser.add_argument("--compare-bundle", type=Path, help="Previous shareable bundle for paired output differences")
    args = parser.parse_args()
    try:
        output_dir, truth_dir = validate_directories(args.output_dir, args.truth_dir)
    except ValueError as error:
        parser.error(str(error))
    output, private = generate(output_dir, truth_dir, site_path=args.site, profile=args.profile,
                               reference_path=args.reference_csv, compare_bundle=args.compare_bundle)
    print(f"Shareable bundle: {output}")
    print(f"Evaluator-only bundle: {private}")


if __name__ == "__main__":
    main()
