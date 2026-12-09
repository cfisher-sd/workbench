#!/bin/bash
# Opens Workbench as a Chrome app window: no tabs or address bar, and ⌘1–⌘9 reach the page.
PORT="${WORKBENCH_PORT:-4646}"
open -na "Google Chrome" --args --app="http://localhost:$PORT"
