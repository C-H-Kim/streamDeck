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

## Mac에서 실행되는 동작

- 앱 목록은 사용자·시스템의 일반 앱 설치 디렉토리와 유틸리티 디렉토리를 검색합니다. 폴더는 홈 디렉토리 안에서 탐색합니다. 목록과 등록한 버튼에 Mac 앱·폴더 아이콘을 표시합니다.
- 전체 캡처와 영역 캡처는 `~/Pictures/Stream Deck Captures`에 저장합니다. 전체 캡처는 외부 모니터를 포함해 활성 화면마다 PNG를 하나씩 저장합니다. 영역은 Mac에서 지정합니다.
- 캡처나 화면 잠금이 실패하면 Mac 시스템 설정에서 서버를 실행한 앱의 화면 기록, 자동화 또는 손쉬운 사용 권한을 확인하세요.

시계·날씨, 시스템 모니터, 미디어, 포토 프레임 영역에는 연동 예정 상태를 표시합니다.

## 검증

```sh
npm run check
npm test
```

[기획서](docs/project-plan.md) · [디자인 결정 기록](docs/design-decisions.md) · [기술 검증 노트](docs/technical-validation.md)
