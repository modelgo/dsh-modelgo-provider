[← README로 돌아가기](README.ko.md) · [简体中文](configuration.zh.md) · [English](configuration.en.md) · [日本語](configuration.ja.md) · **한국어**

# 설정

모두 선택 사항입니다. 프로필의 `cordis.patch.yml`에서 플러그인 행을 덮어씁니다.

```yaml
- id: modelgo
  config:
    sites:
      modelgo:
        models:                   # 비어 있지 않으면 여기에 적은 모델만 제공
          - id: some-new-model
            contextWindow: 256000
            input: [text, image]
            reasoningLevels: [low, high]        # off는 쓰지 않음: 아래 참고
```

| 필드 | 기본값 | 의미 |
|---|---|---|
| `sites.modelgo.enabled` | `true` | 모델 선택기에 ModelGo 표시 |
| `sites.modelgo.apiKeyEnv` | `MODELGO_API_KEY` | 키를 보관하는 자격 증명의 참조 이름 |
| `sites.modelgo.baseURL` | `https://api.modelgo.ai` | 사이트 주소 |
| `sites.modelgo.displayName` | `ModelGo` | 선택기의 그룹 제목 |
| `sites.modelgo.headers` | 없음 | 추가 HTTP 헤더 |
| `sites.modelgo.models` | `[]` | 비어 있으면 사이트에 있는 모든 채팅 모델을, 목록이 있으면 그 모델만 제공 |
| `sites.modelgo.picker` | 모두 표시 | 그중 선택기에 표시할 모델과 표시 이름. 플러그인 페이지가 기록합니다 |
| `imageTool.enabled` | `false` | 이미지 도구 제공. 이미지마다 요금이 부과됩니다 |
| `imageTool.model` | 없음 | 이미지 모델. 지정하지 않으면 도구를 제공하지 않습니다 |
| `imageCompare.enabled` | `false` | **Images** 탭의 이미지 모델 비교. 켜져 있는 동안 이미지마다 프롬프트, 모델, 설정을 함께 저장합니다([네트워크와 개인정보 보호](privacy.ko.md) 참고) |
| `pricing.enabled` | `true` | ModelGo 공개 가격을 읽어 호출마다 비용을 추정하고 사용량을 기록(끄면 사용량을 기록하지 않고 세션의 ModelGo 탭도 숨김) |
| `peakHint.enabled` | `true` | 메시지 입력창 위에 피크 시간대 안내 표시(`pricing.enabled`가 꺼져 있을 때도 표시하지 않음) |
| `insight.enabled` | `true` | **Insight** 탭. 탭을 열면 이 컴퓨터의 세션 로그를 읽어 집계. 꺼져 있으면 읽지 않음([네트워크와 개인정보 보호](privacy.ko.md#insight가-읽고-저장하는-내용) 참고) |
| `autoUpdate.enabled` | `false` | 유휴 상태일 때 플러그인을 자동으로 업데이트(먼저 알아 둘 두 가지를 포함해 [자동 업데이트](updates.ko.md) 참고). 꺼져 있으면 새 버전을 플러그인 페이지에서 **Update**와 함께 안내합니다 |
| `newModelNotice.enabled` | `true` | Models 탭을 열 때까지 사이드바의 ModelGo 옆에 새 모델 개수 표시. "New" 태그와 필터는 어느 쪽이든 유지됩니다(`pricing.enabled`가 꺼져 있을 때도 표시하지 않음) |
| `pickerMarks.enabled` | `true` | 대화의 모델 선택기와 모델 버튼에 공급사 아이콘과 "New"·할인 라벨을 표시. 끄면 DSH 원래 모습으로 돌아가며 Models 탭은 그대로입니다 |
| `voice.enabled` | `false` | **Voice call**(음성 통화): DSH 창에서 말로 컴퓨터를 조작하고 언제든 끼어들 수 있음. 통화 중 음성은 ModelGo의 실시간 음성 모델로 전송되며 사용량에 따라 과금됩니다([네트워크와 개인정보 보호](privacy.ko.md#음성-통화) 참고) |
| `voice.quick` | `true` | 통화 중 앱과 사이트 열기, 검색, 음량 조절을 메인 모델이나 클릭 없이 바로 함. DSH와 창이 같은 Mac에 있을 때만 사용 가능([네트워크와 개인정보 보호](privacy.ko.md#음성-통화) 참고) |
| `voice.bar` | `true` | 통화 중 다른 앱이 앞에 있는 동안 화면 오른쪽 위에 작은 막대를 표시: 현재 단계, 중지 버튼, 마이크 스위치. DSH와 창이 같은 Mac에 있을 때만 사용 가능([네트워크와 개인정보 보호](privacy.ko.md#음성-통화) 참고) |
| `voice.idleSeconds` | `90` | 통화 중 이 시간(초) 동안 조용하면 마이크를 끄고 연결을 끊음. 60–300 |
| `answerCompare.enabled` | `false` | **Compare answers**(답변 비교): 질문 하나에 모델 2~3개가 답하는 **Answers** 탭을 추가. 모델마다 사용량에 따라 한 번씩 과금되며 최근 20회를 이 컴퓨터에 보관([네트워크와 개인정보 보호](privacy.ko.md#답변-비교) 참고) |
| `vision.enabled` | `false` | **Pictures for models that cannot see**: 이미지를 못 보는 모델에 준 이미지를 메시지와 함께 볼 수 있는 모델에 먼저 보내 글로 옮김. 새 이미지마다 호출이 한 번 늘고 사용량에 따라 과금([네트워크와 개인정보](privacy.ko.md#이미지를-못-보는-모델을-위한-이미지) 참고) |
| `vision.model` | 자동 | 이미지를 보는 모델. 비어 있으면 플러그인 추천 중 키로 쓸 수 있고 직접 숨기지 않은 첫 번째 |
| `vision.perTurn` | `10` | 한 턴에 보는 새 이미지의 최대 수, 1–50. 하위 에이전트는 따로 셈 |
| `vision.instead` | `false` | 다른 플러그인이 이미 이 모델들에 이미지를 지원하더라도 이쪽을 쓸지 여부. 플러그인 페이지가 기록 |
| `pricing.catalogURL` | 사이트별 | 가격 카탈로그 주소. 비어 있으면 사이트 주소에 맞는 것을 고릅니다 |
| `catalogTtlMs` | `600000` | 가져온 모델 목록을 재사용하는 시간 |
| `streamIdleTimeoutMs` | `300000` | 이 시간 동안 응답이 없는 스트림을 중단 |
| `retryPolicy` | DSH 기본값 | 모델 요청의 재시도 정책 |

모델 항목에는 `id`가 필수이며 `name`, `contextWindow`, `maxTokens`, `input`, `reasoningLevels`, `api`(`openai-completions`, `anthropic-messages`, `openai-responses` 중 하나)를 선택적으로 지정할 수 있습니다.

## 추론 수준(`reasoningLevels`)

모델 선택기에 표시할 수준을 `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` 중에서 지정합니다. 모델이 지원하는 것만 쓰세요. 지정하지 않으면 플러그인에 포함된 수준을 쓰고, 지정하면 그 목록만 씁니다.

수준을 적는 것은 그 수준을 표시할지만 정합니다. 플러그인에 이미 포함된 수준이면(`off`는 아래 참고) 보내는 내용은 적지 않고 골랐을 때와 완전히 같습니다. 포함되지 않은 수준은 수준 이름 그대로 보냅니다. 수준을 구분하지 않는 모델도 있으며, 이런 모델에서는 수준을 더 적어도 추가 효과가 없습니다.

아래의 `off` 규칙은 직접 쓴 목록에만 적용됩니다. `reasoningLevels`를 쓰지 않을 때의 동작은 바뀌지 않았습니다.

`off`(추론 끄기, 메뉴에는 Off로 표시)는 그 모델의 추론을 끄는 방법이 플러그인에 포함된 데이터에 있을 때만 유효합니다(예: deepseek-flash). 다음 경우에는 `off`를 써도 Off를 표시하지 않으며, 다른 수준은 그대로 쓸 수 있습니다.

- 포함된 데이터에 추론을 끌 수 없다고 적힌 모델(예: gpt-6.3-astra).
- 추론을 끄는 방법을 플러그인이 모르는 모델(예: 새로 나와 아직 등록되지 않은 모델, `api`로 프로토콜을 바꿔 끄는 방법을 쓸 수 없게 된 모델). 포함된 데이터에서 `none`으로 끄는 모델(예: gpt-6-sol)은 Responses로 바꿔도 Off를 표시합니다.
- `off`만 쓴 경우. 다른 수준이 적어도 하나 더 필요합니다.

Off를 표시하지 않을 때는 **Models** 탭의 해당 모델 아래에 이유를 표시합니다.

Off가 표시된다고 해서 추론하지 않는다는 보장은 없습니다. 일부 모델(예: claude-opus-5.5, glm-5.3)은 Off를 골라도 추론할 수 있습니다. [작동 방식과 지원 프로토콜](protocols.ko.md)을 참고하세요.

## 최대 출력(`maxTokens`)

ModelGo는 요청을 실행하기 전에 최대 출력만큼의 비용을 잔액에서 미리 잡아 두고, 쓰지 않은 만큼 돌려줍니다. 최대 출력이 전체 컨텍스트에 가까우면 요청 하나가 잔액을 많이 차지하므로, 잔액이 적을 때 거부되기 쉽습니다. 그래서 플러그인이 보내는 값에는 상한이 있습니다.

| 값의 출처 | 최대 전송 값 |
|---|---|
| `maxTokens`를 쓰지 않았거나 DSH가 직접 지정한 경우(컨텍스트 압축 등) | 128,000. 모델의 출력 한도를 알면 그 한도도 넘지 않음 |
| 직접 쓴 `maxTokens`, 모델의 출력 한도를 아는 경우 | 그 모델의 출력 한도. 한도가 전체 컨텍스트와 거의 같으면 컨텍스트의 절반 |
| 직접 쓴 `maxTokens`, 모델의 출력 한도를 모르는 경우 | 128,000 |

알려진 출력 한도는 ModelGo가 공개한 값과 플러그인에 포함된 데이터에서 가져옵니다. 쓴 값이 한도를 넘으면 **Models** 탭의 해당 모델 아래에 쓴 값, 실제로 보내는 값, 이유를 표시합니다. 한도보다 작은 값은 그대로 보냅니다.
