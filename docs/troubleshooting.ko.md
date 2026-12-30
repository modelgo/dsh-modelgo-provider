[← README로 돌아가기](README.ko.md) · [简体中文](troubleshooting.zh.md) · [English](troubleshooting.en.md) · [日本語](troubleshooting.ja.md) · **한국어**

# 문제 해결

먼저 **Plugins → ModelGo → Usage**를 열고 맨 아래의 **Self-check and updates**를 펼치세요. 키, 네트워크, 모델, 이미지 도구를 점검하고 다음에 할 일을 알려 줍니다.

| 증상 | 원인 |
|---|---|
| 모델 선택기에 ModelGo 그룹이 없음 | 아직 저장된 키가 없습니다. **Plugins → ModelGo**에서 설정하세요 |
| 키가 유효하지 않다고 나옴 | 키가 끝까지 복사되지 않았거나 삭제되었습니다. 콘솔에서 확인하거나 새로 만든 뒤 **Replace key**를 클릭하세요 |
| 키에 모델 목록을 읽을 권한이 없다고 나옴 | 키는 맞지만 권한이 부족합니다. 콘솔에서 권한을 확인하세요. 팀 키라면 관리자에게 문의하세요 |
| 잔액이 있는데 모자란다며 거절됨 | 가장 긴 답변의 비용을 먼저 잡아 두고, 쓰지 않은 만큼 돌려줍니다. 충전한 뒤 다시 시도하거나 더 저렴한 모델로 바꾸세요. 다른 요청이 잡아 둔 경우에는 끝날 때까지 기다리세요 |
| 있어야 할 모델이 없음 | **Plugins → ModelGo**에서 꺼져 있거나(**More filters**의 Hidden으로 찾기), 모델 마켓플레이스에 표시되지 않거나(**More filters**의 Not in marketplace로 찾기), 키 정책에서 허용하지 않거나, 채팅 모델이 아닙니다 |
| 이전 대화의 모델 버튼에 "Select model"이 표시됨 | 그 대화가 쓰는 모델이 숨겨져 있습니다. 대화는 계속 쓸 수 있으며, 모델을 켜면 이름이 다시 표시됩니다 |
| 요청해도 이미지를 생성하지 않음 | 이미지 도구가 꺼져 있거나 이미지 모델을 고르지 않았습니다. 대화 모델이 도구 호출을 지원해야 합니다 |
| 이미지를 붙여 넣으면 모델이 이미지를 지원하지 않는다고 나옴 | 이미지를 볼 수 있는 모델로 바꾸거나 **Models** 탭에서 **Pictures for models that cannot see**를 켜세요. 이미 켰다면 그 카드를 확인하세요. 고른 모델을 쓸 수 없게 되었거나, 어느 플러그인을 쓸지 선택을 기다리는 중입니다 |
| 답변 아래에 이미지를 읽지 못했다고 나옴 | 표시된 이유를 해결한 뒤 이미지를 다시 보내세요. 플러그인이 자동으로 다시 시도하지 않습니다 |
| 이미지 생성이 너무 오래 걸림 | 몇 분이 걸리는 이미지 모델도 있습니다. 품질이나 크기를 낮춰 요청하거나 다른 이미지 모델을 고르세요 |
| 플러그인 페이지에 업데이트 안내가 나오지 않음 | 먼저 **Usage** 탭 맨 아래 **Self-check and updates**의 **Plugin updates**를 확인하세요. 배포된 지 1시간이 안 된 버전은 방금 배포되었다고 표시되므로 1시간이 지난 뒤 다시 확인하세요. 실행 중인 DSH와 호환되지 않거나, 지원이 중단되었거나, 사전 출시인 새 버전은 건너뜁니다. 조건에 맞는 다른 새 버전이 있으면 평소대로 안내하고, 찾은 새 버전 중 조건에 맞는 것이 없으면 "Up to date"로 표시합니다. GitHub 주소로 설치한 플러그인에는 새 버전을 안내하지 않으므로, 제거한 뒤 패키지 이름으로 다시 추가하세요 |
| 업데이트 중에 ModelGo가 사라짐 | DSH의 라이브 리로드가 켜져 있으면 DSH가 이전 버전을 제거한 뒤 새 버전을 설치하므로 그동안 ModelGo가 페이지에 없습니다. ModelGo 플러그인 페이지에서 확인한 업데이트라면 오른쪽 아래 패널을 보세요. 자동 업데이트에는 패널이 없습니다. 도중에 DSH를 종료했다면 **Add plugin**으로 `@model-go/dsh-modelgo-provider`를 다시 설치하세요. 키와 설정은 남아 있습니다 |
| 답변이 중간에 멈춤 | 기본 출력 한도에 도달했을 수 있습니다. [알려진 제한 사항](design.ko.md#알려진-제한-사항)을 참고해 `maxTokens`를 높이세요 |

해결되지 않으면 모델 ID와 **Copy diagnostics**로 복사한 내용을 넣어 [issue를 등록](https://github.com/modelgo/dsh-modelgo-provider/issues/new/choose)해 주세요. 계정, 결제, 키 문제는 공개 issue에 올리지 말고, [새 issue 페이지](https://github.com/modelgo/dsh-modelgo-provider/issues/new/choose)에서 "Account, billing or key problems"를 골라 연락처를 확인하거나 [modelgo.ai](https://modelgo.ai/?utm_source=dsh-market&utm_medium=sponsorship&utm_content=market_first_plugin&campaign_id=dsh-market&ad_group_id=market_first_plugin) 콘솔에서 문의해 주세요.
