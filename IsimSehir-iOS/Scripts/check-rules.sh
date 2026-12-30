#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Compile and run the app's exact rules and regression assertions without a test bundle.
tmp=$(mktemp -d "${TMPDIR:-/tmp}/isimsehir-rules.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
{
  cat IsimSehir/Rules.swift
  echo
  cat Tests/RuleTests.swift
  echo
  echo 'let report = runRuleChecks()'
  echo 'print(report)'
  echo 'if report != "PASS 51" { fatalError(report) }'
} > "$tmp/main.swift"
if command -v xcrun >/dev/null 2>&1; then
  xcrun swiftc "$tmp/main.swift" -o "$tmp/rule-checks"
else
  swiftc "$tmp/main.swift" -lm -o "$tmp/rule-checks"
fi
"$tmp/rule-checks"


