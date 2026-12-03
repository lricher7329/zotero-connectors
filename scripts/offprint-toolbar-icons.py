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
"""Make Offprint's item-type toolbar icons from Zotero's.

Zotero's icons in icons/badged show an item type with a red Z in the lower right
corner. This writes a copy of each with Offprint's page mark in the Z's place. The
originals are left as they are; the build draws its toolbar images from the copies.

Usage: offprint-toolbar-icons.py <icons/badged> <output directory>
"""

import sys
from pathlib import Path

# The Z, the same path in every icon; some carry an opacity attribute before it
Z_PATH = (
	'd="M16 9.865L15.582 9H10.137V10.4V10.4605H13.4795L9.71301 15.1165L10.137 16H16'
	'V14.571V14.5105H12.2925L16 9.865Z" fill="#DB2C3A"/>'
)
# Offprint's page with its folded corner and ring, in the Z's 7-pixel corner
MARK = (
	'<path d="M10.2 9H13.5L16 11.5V15.1C16 15.6 15.6 16 15.1 16H10.2C9.7 16 9.3 15.6 9.3 15.1'
	'V9.9C9.3 9.4 9.7 9 10.2 9Z" fill="#2F6FD0"/>\n'
	'<path d="M13.5 9V10.7C13.5 11.1 13.9 11.5 14.3 11.5H16L13.5 9Z" fill="#16407F"/>\n'
	'<circle cx="12.4" cy="13.3" r="1.15" stroke="white" stroke-width="0.9"/>'
)


def convert(svg: str, name: str) -> str:
	lines = svg.split("\n")
	found = [i for i, line in enumerate(lines) if line.rstrip().endswith(Z_PATH)]
	if len(found) != 1:
		raise SystemExit(f"{name}: expected one Z, found {len(found)}")
	lines[found[0]] = MARK
	return "\n".join(lines)


def main() -> None:
	if len(sys.argv) != 3:
		raise SystemExit(__doc__)
	source, out = Path(sys.argv[1]), Path(sys.argv[2])
	out.mkdir(parents=True, exist_ok=True)
	icons = sorted(source.glob("*.svg"))
	if not icons:
		raise SystemExit(f"No icons in {source}")
	for icon in icons:
		(out / icon.name).write_text(convert(icon.read_text(), icon.name))


if __name__ == "__main__":
	main()
