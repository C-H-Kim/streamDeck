"""Install the KMA neighborhood forecast grid catalog in the Mac data directory."""

import io
import json
import math
import os
import sys
import tempfile
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path


# KMA Data Open Portal, 2026 Q3 (board 70342). See the README for the source.
DOWNLOAD = "https://data.kma.go.kr/download/download.do"
PARAMS = {"fileGrupNo": "13042", "fileNo": "6680", "chkFileName": "동네예보지점좌표(위경도)_260930.xlsx"}
MAX_SIZE = 8 * 1024 * 1024
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def download():
    request = urllib.request.Request(DOWNLOAD, data=urllib.parse.urlencode(PARAMS).encode())
    with urllib.request.urlopen(request, timeout=25) as response:
        return response.read(MAX_SIZE + 1)


def read_catalog(data):
    if len(data) > MAX_SIZE:
        raise ValueError("격자표 파일의 크기가 너무 큽니다.")
    with zipfile.ZipFile(io.BytesIO(data)) as workbook:
        def xml(path):
            if workbook.getinfo(path).file_size > MAX_SIZE:
                raise ValueError("격자표 시트의 크기가 너무 큽니다.")
            return ET.fromstring(workbook.read(path))

        strings = ["".join(node.text or "" for node in item.findall(".//m:t", NS))
                   for item in xml("xl/sharedStrings.xml")]
        rows = xml("xl/worksheets/sheet1.xml").findall("m:sheetData/m:row", NS)

    regions = []
    for row in rows:
        cells = {}
        for cell in row.findall("m:c", NS):
            value = cell.findtext("m:v", None, NS)
            column = cell.get("r", "").rstrip("0123456789")
            if value is not None:
                cells[column] = strings[int(value)] if cell.get("t") == "s" else value
        if cells.get("A") != "kor" or not cells.get("C"):
            continue
        name = " ".join(cells[field].strip() for field in ("C", "D", "E") if cells.get(field, "").strip())
        latitude, longitude = float(cells["O"]), float(cells["N"])
        nx, ny = int(cells["F"]), int(cells["G"])
        if math.isfinite(latitude) and math.isfinite(longitude) and 1 <= nx <= 149 and 1 <= ny <= 253:
            regions.append(dict(name=name, latitude=latitude, longitude=longitude, nx=nx, ny=ny))
    if len(regions) < 1000:
        raise ValueError("기상청 격자표에서 충분한 행정구역을 찾지 못했습니다.")
    return regions


def main():
    if len(sys.argv) > 2:
        raise ValueError("격자표 경로는 하나만 입력할 수 있습니다.")
    data = Path(sys.argv[1]).expanduser().read_bytes() if len(sys.argv) == 2 else download()
    regions = read_catalog(data)
    directory = Path(os.environ.get("STREAM_DECK_DATA_DIR") or Path.home() / "Library/Application Support/Stream Deck")
    directory.mkdir(parents=True, mode=0o700, exist_ok=True)
    file = directory / "kma-regions.json"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(regions, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
            temporary.replace(file)
        finally:
            temporary.unlink(missing_ok=True)
    print(f"기상청 행정구역 {len(regions)}개를 Mac의 로컬 설정에 저장했습니다.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, IndexError, zipfile.BadZipFile, ET.ParseError) as error:
        sys.exit(f"기상청 격자표를 설치하지 못했습니다. {error}")
