# 2026 인천교회 청년회 대림절 묵상

2026년 대림절 27일(11월 29일~12월 25일) 동안 매일 말씀 묵상과 주간 종합 묵상을 기록할 수 있는 웹 애플리케이션입니다.

## 주요 기능
- **닉네임 + 개인 암호(3자 이상)** 로그인 및 브라우저 종단간 암호화(AES-GCM)로 본인만 묵상 열람 가능
- 왼쪽 참여 닉네임 현황 및 달성 일수 표시
- 본인 닉네임 기록 삭제 기능
- **Cloudflare Workers + KV** 지원 (잠자기 모드 없음, 데이터 영구 보존)

---

## Cloudflare Workers 무료 배포 가이드 (잠자기 모드 없음 · 추천)

1. **Cloudflare KV 네임스페이스 생성**
   - [Cloudflare 대시보드](https://dash.cloudflare.com/) 로그인 → 좌측 **Storage & Databases → KV** → **Create a namespace**
   - 이름: `ADVENT_KV` 입력 후 생성 → 생성된 **Namespace ID** 복사
   - 이 저장소의 `wrangler.jsonc` 파일에서 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` 부분을 복사한 ID로 교체 후 커밋

2. **Cloudflare Workers GitHub 연동 배포**
   - Cloudflare 대시보드 → **Workers & Pages → Create → Workers → Connect to Git**
   - GitHub 저장소 `jukite2000/incheon-young-adult-advent-2026` 선택
   - **Deploy command**: `npx wrangler deploy` (기본값 유지)
   - 배포 완료 후 Workers 설정 → **Bindings**에 `ADVENT_KV`가 연결되어 있는지 확인 (필요 시 `SESSION_SECRET` 환경 변수 추가)

---

## 대안: Render + Upstash Redis 무료 배포
- [Upstash](https://upstash.com/) 무료 Redis 생성 후 `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`을 Render 환경 변수에 등록해 배포할 수도 있습니다.
