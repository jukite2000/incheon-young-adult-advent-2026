# 2026 인천교회 청년회 대림절 묵상

2026년 대림절 27일(11월 29일~12월 25일) 동안 매일 말씀 묵상과 주간 종합 묵상을 기록할 수 있는 웹 애플리케이션입니다.

## 주요 기능
- **닉네임 + 개인 암호(3자 이상)** 로그인 및 브라우저 종단간 암호화(AES-GCM)로 본인만 묵상 열람 가능
- 왼쪽 참여 닉네임 현황 및 달성 일수 표시
- 본인 닉네임 기록 삭제 기능
- 외부 DB(Upstash Redis) 연동 시 무료 서버 잠자기/재배포 후에도 데이터 영구 보존

## 무료 서버 배포 가이드 (Render + Upstash Redis)

1. **Upstash 무료 DB 생성**
   - [Upstash](https://upstash.com/) 가입 후 **Create Database** 클릭 (Region은 `ap-northeast-1` 등 가까운 곳 선택)
   - 생성된 DB 상세 화면의 **REST API** 항목에서 `UPSTASH_REDIS_REST_URL`과 `UPSTASH_REDIS_REST_TOKEN` 복사

2. **Render 무료 서버 배포**
   - [Render](https://render.com/) 가입 후 **New + → Web Service** (또는 **Blueprint**) 선택
   - GitHub 저장소 `jukite2000/incheon-young-adult-advent-2026` 연결
   - Start Command: `npm start`
   - **Environment Variables**에 아래 2개 추가:
     - `UPSTASH_REDIS_REST_URL`: Upstash에서 복사한 URL
     - `UPSTASH_REDIS_REST_TOKEN`: Upstash에서 복사한 Token
   - Deploy 클릭
