[← README로 돌아가기](README.ko.md) · [简体中文](development.zh.md) · [English](development.en.md) · [日本語](development.ja.md) · **한국어**

# 개발

```sh
npm test                 # 단위 테스트, 네트워크 불필요
npm run smoke:e2e        # 실제 dsh + 로컬 모의 게이트웨이: 두 가지 채팅 프로토콜과 이미지 도구
npm run smoke:voice      # 실제 dsh + 로컬 모의 음성 서비스 + 실제 Chrome: 음성 통화
npm run smoke:bar        # macOS 전용, 수동: 음성 통화 막대를 몇 초 동안 실제로 띄워 확인
npm run smoke:live       # 환경 변수의 키로 실제 사이트를 읽기 전용 점검
npm run release:check    # 릴리스 전 확인: 변경 이력에 "미출시" 항목이 남아 있지 않아야 함
node scripts/mock-gateway.mjs   # 모의 게이트웨이만 실행해 키 입력란을 직접 시험
node scripts/official-prices.mjs   # 카탈로그의 할인 전 가격을 공급사 공개 가격과 직접 대조, 쓰기 없음
```

`scripts/official-prices.mjs`는 배포 전에 직접 실행하는 점검 도구입니다. CI에 포함되지 않으며 정기 실행도 하지 않습니다. models.dev와 LiteLLM에서 공급사의 달러 공개 가격을 읽어 ModelGo 가격 카탈로그와 비교하고 결과를 출력합니다. `--write`를 붙이면 `data/official-prices.json`을 갱신합니다. `catalog_verified`는 확인을 마쳐 페이지에서 "official price"로 부르는 모델이고, `catalog_overstated`는 할인 전 가격이 공급사 공식 가격보다 높다고 사람이 확인해 할인을 표시하지 않는 모델입니다(현재 없음). 카탈로그 가격보다 높은 보충 가격은 아직 공급사 페이지에서 하나씩 확인하지 않았으므로 `--write`는 이를 `scripts/official-prices-pending.json`에 둡니다(플러그인이 읽지 않고 패키지에도 없음). 확인한 뒤 `--with-supplements`로 배포 목록에 기록합니다. IPv6에서 멈추면 먼저 `NODE_OPTIONS=--network-family-autoselection-attempt-timeout=500`을 설정하세요.

실행할 때마다 직접 확인해야 할 항목을 마지막에 출력합니다. `models`에 직접 입력한 공식 가격(현재 DeepSeek 모델 2개)은 피크 시간대를 포함해 공급사 페이지와 대조하고 `checked_on`을 갱신합니다. `catalog_verified`에서 `currency`가 `CNY`인 위안화 가격(GLM, Kimi, MiniMax, StepFun, Qwen)은 `source`에 적힌 공급사의 중국 본토 가격 페이지와 하나씩 대조해 가격과 `checked_on`을 갱신합니다. `--write`는 이 값을 바꾸지 않으며 그날 확인한 것으로 취급하지도 않습니다. 페이지에 없는 단가는 `unconfirmed`에 적으며, 플러그인은 이를 공식 가격으로 쓰지 않습니다. 환율을 공급사 단위로 역산하므로 위안화 항목마다 `vendor`가 필요합니다. 스크립트는 카탈로그의 현재 환율도 출력합니다. 카탈로그가 확인된 가격과 맞지 않거나 환율을 역산할 수 없으면 출력 맨 끝(NEEDS ACTION)에 따로 표시하고 종료 코드 3을 반환합니다. models.dev의 중국 본토 가격은 공통 환율을 먼저 구한 뒤 하나씩 비교합니다. 1.5% 넘게 어긋난 가격과, 카탈로그 환율이 그 공통 환율과 3% 넘게 차이 나는 경우(카탈로그 전체가 같은 비율로 틀렸을 때는 이것이나 공급사 페이지로만 알 수 있음)는 확인을 권하는 항목으로 표시하며 종료 코드는 바꾸지 않습니다. `--out`이 새 파일을 가리키면 직접 관리하는 내용은 `data/official-prices.json`에서 읽습니다. `lib/official.js`의 공휴일 표 `CN_HOLIDAYS`는 **매년 갱신해야** 합니다. 중국 국무원이 다음 해 공휴일을 발표하면(보통 연말 전) 그해를 추가하세요. 등록되지 않은 해에는 피크 시간대의 DeepSeek 호출을 공식 가격과 비교하지 않습니다.

`smoke:e2e`를 실행하려면 `PATH`에 `dsh`가 있어야 합니다(또는 `DSH_BIN` 설정). 패키징한 tarball을 격리된 `DSH_HOME`에 설치하며 실제 키는 사용하지 않습니다.

## 확인한 DSH 버전

CI에서는 0.2.1-rc.2, 0.2.2-rc.1, 0.2.2-rc.5, 0.2.3-alpha.4, 0.3.0-rc.2, 0.4.0-alpha.1, 0.4.1-alpha.2에서 플러그인을 실행합니다. 0.4.x는 0.4.0-alpha.1, 0.4.0-rc.2, 0.4.1-alpha.2에서 확인했습니다.

## 배너 다시 만들기

```sh
node scripts/render-banner.mjs           # 최신 가격을 읽어 두 언어의 정지 이미지와 애니메이션을 다시 그림
node scripts/banner-prices.mjs           # 예시로 쓸 수 있는 모델과 가격 나열
node scripts/banner-prices.mjs --check   # 배너의 숫자가 가격 카탈로그와 다르면 오류
```

- Chrome과 libwebp(`brew install webp`)가 필요합니다. 레이아웃과 문구는 `docs/images/banner-src/banner.html`에 있습니다.
- 배너의 가격은 직접 입력하지 않습니다. 스크립트가 공개 가격 카탈로그를 읽고, `data/official-prices.json`에서 공식 가격을 확인한 모델만 사용합니다. 어떤 모델을 넣을지는 `scripts/banner-prices-lib.mjs`의 `PICKS`로 정합니다.
- `docs/images/sponsors/`는 이전 배너입니다. npm에 이미 배포된 버전의 README가 지금도 표시하므로 삭제하지 마세요.
