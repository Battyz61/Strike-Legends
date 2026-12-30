#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Interpret the app's exact rules and independent assertions without a test bundle.
{
  cat IsimSehir/Rules.swift
  echo
  cat Tests/RuleTests.swift
  echo
  echo 'let report = runRuleChecks()'
  echo 'print(report)'
  echo 'if report != "PASS 16" { fatalError(report) }'
} | xcrun swift -
