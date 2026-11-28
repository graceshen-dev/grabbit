#!/bin/zsh
# Connects the SafetyClip (ESP32) to Grabbit over Bluetooth.
# Run from Terminal so macOS can ask for Bluetooth permission. Keep this window open.
cd "$(dirname "$0")/backend" || exit 1
echo "Grabbit clip bridge: looking for 'SafetyClip' over Bluetooth..."
echo "(The Grabbit backend must be running. Press Ctrl+C to stop.)"
echo
exec .venv/bin/python -m app.ble_bridge
