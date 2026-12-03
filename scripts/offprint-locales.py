#!/usr/bin/env python3
# Copyright © 2026 Lawrence Richer
#
# This file is part of a modified version of Zotero Connector. It was added on
# 2026-12-03 and is not part of Zotero.
#
# This program is free software: you can redistribute it and/or modify it under the
# terms of the GNU Affero General Public License as published by the Free Software
# Foundation, either version 3 of the License, or (at your option) any later version.
#
# This program is distributed in the hope that it will be useful, but WITHOUT ANY
# WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
# PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License along
# with this program. If not, see <http://www.gnu.org/licenses/>.

"""Name the extension Offprint in the translated strings.

The translations come from Zotero and call the extension "Zotero Connector" in each
language's own words. Nearly all of them build that name from one string,
`appConnector` ("$1 Connector", "Connecteur $1", ...), so this sets that string to
"Offprint" and replaces the name where a translator wrote it out in full. "Zotero" on
its own still names the desktop app and is left alone. The English strings are this
repository's own and are not touched.

Usage: offprint-locales.py <_locales directory>
"""

import json
import re
import sys
from pathlib import Path

NAME = "Offprint"
APP = "Zotero"


def written_names(app_connector: str) -> list[str]:
	"""The ways a locale writes the extension's name out in full."""
	# Written with the app's name, or with the placeholder the app's name is put into
	names = set()
	templates = {"$1 Connector", "$1-Connector", "$1Connector"}
	if "$1" in app_connector:
		templates |= {app_connector, app_connector.replace(" ", "-")}
	for template in templates:
		names |= {template, template.replace("$1", APP)}
	# Longest first, so a longer name isn't half-replaced by a shorter one inside it
	return sorted(names, key=len, reverse=True)


def convert(strings: dict) -> int:
	entry = strings.get("appConnector")
	names = written_names(entry["message"] if entry else "")
	pattern = re.compile("|".join(re.escape(name) for name in names), re.IGNORECASE)
	changed = 0
	for key, value in strings.items():
		message = value.get("message")
		if not isinstance(message, str):
			continue
		new = NAME if key == "appConnector" else pattern.sub(NAME, message)
		if new != message:
			value["message"] = new
			changed += 1
	return changed


def main() -> None:
	if len(sys.argv) != 2:
		raise SystemExit(__doc__)
	files = sorted(
		f for f in Path(sys.argv[1]).glob("*/messages.json") if f.parent.name != "en"
	)
	if not files:
		raise SystemExit(f"No translated strings in {sys.argv[1]}")
	for file in files:
		strings = json.loads(file.read_text(encoding="utf-8"))
		if convert(strings):
			file.write_text(
				json.dumps(strings, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8"
			)


if __name__ == "__main__":
	main()
