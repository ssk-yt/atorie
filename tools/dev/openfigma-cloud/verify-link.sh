#!/bin/bash
# Prints the newest email-verification link this Cloud sent to an address, from Mailpit, to hand
# to the person who signed up (the Cloud sends no real mail). Usage: verify-link.sh <email>
set -euo pipefail
address="${1:?Usage: verify-link.sh <email>}"
curl -fsS "http://127.0.0.1:28498/api/v1/search?query=to:$address" | python3 -c '
import json, re, sys, urllib.request
found = json.load(sys.stdin).get("messages", [])
if not found:
    sys.exit("No mail for that address yet")
message = json.load(urllib.request.urlopen("http://127.0.0.1:28498/api/v1/message/" + found[0]["ID"]))
links = re.findall(r"https://[^\s\"<>]+verify-email[^\s\"<>]*", message.get("Text", "") + message.get("HTML", ""))
print(links[0] if links else "No verification link in the newest mail")
'
