# Stream Deck

같은 Wi-Fi에서 iPad로 Mac 앱·폴더를 열고 시스템 동작을 실행하는 개인용 웹 컨트롤 덱입니다.

## 실행

Mac에서 Node.js 20 이상과 Xcode Command Line Tools를 사용합니다. Command Line Tools가 없으면 `xcode-select --install`로 설치하세요. 프로젝트 루트에서 다음 명령을 실행하세요.

```sh
npm ci
npm run build
npm start
```

1. Mac 터미널에 출력된 **접속 주소**를 같은 Wi-Fi의 iPad Safari에서 엽니다.
2. 터미널에 표시된 **8자리 연결 코드**를 입력합니다. Mac 서버를 다시 시작하면 새 코드로 연결합니다.
3. 바로가기에서 Safari 같은 앱 버튼을 누릅니다. **+ 카테고리**로 그룹을 만들고, **버튼 추가**에서 앱·폴더·시스템 동작을 고릅니다. **편집**에서 순서 변경과 삭제를 한 뒤 **완료**를 누르면 저장됩니다.

### iPad 홈 화면에서 웹 앱으로 열기

iPad Safari에서 Mac 서버 주소를 연 뒤 **공유 → 홈 화면에 추가**를 선택합니다. **웹 앱으로 열기** 토글이 보이면 켜고, 토글이 없으면 그대로 추가합니다. 사용자의 iPad에서는 토글 없이 추가해도 Safari 주소창 없이 열리는 것을 확인했습니다. 기존 아이콘이 Safari 탭으로 열린다면 홈 화면에서 해당 아이콘을 지우고 Safari에서 페이지를 새로고침한 뒤 다시 추가합니다. 새 아이콘을 처음 열 때 연결 코드를 다시 입력하라는 메시지가 표시될 수 있습니다. [Apple iPad 사용 설명서](https://support.apple.com/ko-kr/guide/ipad/ipad8f1f7a29/ipados)

서버는 기본 포트 `4180`에서 Mac의 Wi-Fi·유선 연결 IPv4 주소 하나에 바인딩합니다. 네트워크 주소를 찾지 못하면 `127.0.0.1`에서만 열립니다. 신뢰하는 로컬 네트워크에서 사용하세요.

| 환경 변수 | 용도 |
| --- | --- |
| `STREAM_DECK_PORT` | 사용할 포트 지정 |
| `STREAM_DECK_HOST` | Mac의 Wi-Fi·유선 연결 IPv4 주소를 지정하거나, `127.0.0.1`로 Mac에서만 접속 |
| `STREAM_DECK_DATA_DIR` | 설정 디렉토리 지정. 기본값은 `~/Library/Application Support/Stream Deck` |
| `STREAM_DECK_KMA_API_KEY` | 선택 사항. Encoding 인증키를 설정하면 macOS 키체인보다 우선 사용 |

## Mac에서 실행되는 동작

- 앱 목록은 사용자·시스템의 일반 앱 설치 디렉토리와 유틸리티 디렉토리를 검색합니다. 폴더는 홈 디렉토리 안에서 탐색합니다. 목록과 등록한 버튼에 Mac 앱·폴더 아이콘을 표시합니다.
- 전체 캡처와 영역 캡처는 `~/Pictures/Stream Deck Captures`에 저장합니다. 전체 캡처는 외부 모니터를 포함해 활성 화면마다 PNG를 하나씩 저장합니다. 영역은 Mac에서 지정합니다.
- 캡처나 화면 잠금이 실패하면 Mac 시스템 설정에서 서버를 실행한 앱의 화면 기록, 자동화 또는 손쉬운 사용 권한을 확인하세요.

## 시간·날씨

시계와 날짜는 대시보드를 연 기기 기준입니다. 날씨는 기상청 단기예보 조회서비스의 초단기실황에서 현재 기온과 강수 형태를 읽습니다. [공공데이터포털 기상청 API](https://www.data.go.kr/data/15084084/openapi.do)

1. 공공데이터포털에서 **기상청_단기예보 조회서비스** 활용 신청을 하고, 발급된 일반 인증키의 **Encoding** 값을 그대로 사용합니다. 기존에 등록한 Decoding 키도 계속 사용할 수 있습니다.
2. Mac 터미널에서 아래 명령을 실행합니다. 키 입력 프롬프트가 나오면 붙여넣고 Return을 누르세요. 키체인에 등록된 값은 Mac 서버가 시작할 때 읽습니다.

   ```sh
   security add-generic-password -U -a "$(id -un)" -s stream-deck-kma-api-key -w
   ```

3. 프로젝트 폴더에서 지역 목록을 설치한 뒤 서버를 다시 실행합니다.

   ```sh
   npm run weather:regions
   npm start
   ```

**날씨 → 지역 설정**에서 시·군·구나 읍·면·동 이름을 검색하세요. 행정구역 검색은 Mac에 내려받은 공식 지역 목록을 사용합니다. 설치 명령에 기상청의 새 격자표 파일을 직접 넘겨 갱신할 수도 있습니다. 키체인은 Mac 사용자별로 관리되며, 공개 저장소를 내려받은 각 사용자는 자신의 인증키를 등록합니다. [기상청 동네예보 지점 좌표](https://data.kma.go.kr/community/board/detailBoard.do?bbrdNo=70342&bbrdTypeNo=4&pgmNo=92)

Mac의 현재 위치를 얻으면 해당 예보 격자를 우선 사용하고, 위치를 얻지 못하면 설정한 대체 지역을 사용합니다. 권한 창이 표시되지 않으면 Mac에서 `npm run location:authorize`를 실행하세요. 이미 거부했거나 위치 서비스가 꺼져 있으면 **시스템 설정 → 개인정보 보호 및 보안 → 위치 서비스**를 열어 **Stream Deck Location**을 확인하세요. 권한 변경 뒤 대시보드 반영까지 최대 약 1분이 걸릴 수 있습니다. [Apple의 Mac 위치 서비스 설정](https://support.apple.com/ko-kr/guide/mac-help/mchl211c911f/mac)

### 기상청 API 호출 주기

열려 있는 대시보드는 Mac 서버에 약 1분마다 날씨 상태를 확인합니다. Mac 서버는 같은 격자의 기상청 실황을 10분간 재사용합니다. 일반 조회 실패는 5분 뒤에 재시도하고, 기상청이 호출 한도 초과를 반환하면 서버 차원에서 최소 30분간 대기합니다. `Retry-After`가 더 길면 그 값을 따릅니다. 현재 발표 자료가 없을 때는 직전 시간 자료를 한 번 더 조회할 수 있습니다. 대시보드에서 요청이 없으면 서버는 기상청을 주기적으로 호출하지 않습니다.

Mac 서버 한 대가 같은 격자를 하루 종일 조회하면 정상적으로 약 144건입니다. 매번 직전 자료 조회까지 필요하면 정상 주기에서 약 288건이고, 일반 재시도가 하루 종일 이어져도 같은 조건에서는 최대 약 576건입니다. 격자 변경이나 재시작은 호출을 추가할 수 있습니다. 공공데이터포털의 개발계정 한도는 일일 10,000건입니다. [기상청 단기예보 조회서비스](https://www.data.go.kr/data/15084084/openapi.do)

시스템 모니터, 미디어, 포토 프레임 영역에는 연동 예정 상태를 표시합니다.

## 검증

```sh
npm run check
npm test
```

[기획서](docs/project-plan.md) · [디자인 결정 기록](docs/design-decisions.md) · [기술 검증 노트](docs/technical-validation.md)
