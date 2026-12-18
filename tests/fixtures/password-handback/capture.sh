#!/bin/bash
# Run from the repository root with an absolute output directory.
set -eu
out=${1:?capture directory}
mkdir -p "$out"
fixture_dir="$(mktemp -d)"
trap 'rm -rf "$fixture_dir"' EXIT
cp "$(dirname "$0")"/PasswordHandbackFixture.swift "$fixture_dir/"
script="$(cd "$(dirname "$0")" && pwd)/observe.py"
cd "$fixture_dir"
xcrun swiftc PasswordHandbackFixture.swift -o "$fixture_dir/PasswordHandbackFixture"
python3 "$script" "$out"
