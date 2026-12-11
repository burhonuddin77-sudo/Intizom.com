# Server (Eskiz orqali SMS)

## Kompyuterda sinash
    cp .env.example .env      # DEV_MODE=true qoldiring
    node server.js
Kod SMS bo'lib ketmaydi, shu oynada chiqadi.

## Render.com ga joylash (bepul)
1. Bu `server/` papkasini GitHub'ga yuklang.
2. render.com -> New -> Web Service -> o'sha repo.
3. Environment bo'limida `ESKIZ_EMAIL`, `ESKIZ_PASSWORD` ni yozing, `DEV_MODE=false`.
4. Deploy tugagach, manzil chiqadi: `https://nomi.onrender.com`
5. Brauzerda `https://nomi.onrender.com/api/health` oching: `{"ok":true}` chiqsa tayyor.
6. Shu manzilni `namoz_godot/main.gd` dagi `DEFAULT_SERVER` ga yozing va ilovani qayta eksport qiling.

Eslatma: bepul Render 15 daqiqa ishlatilmasa uxlaydi, birinchi so'rov 30-50 soniya kutishi mumkin.
Ma'lumotlar (db.json) qayta deploy qilinganda o'chadi; foydalanuvchilar qayta kirishi kerak bo'ladi.

## Eskiz
- eskiz.uz da ro'yxatdan o'ting, hisobni to'ldiring.
- SMS matni (shablon) Eskiz'da tasdiqlangan bo'lishi kerak, aks holda SMS ketmaydi.
- Sinov hisobida faqat Eskiz bergan standart matn ruxsat etiladi; `SMS_TEXT` ni shunga moslang.
