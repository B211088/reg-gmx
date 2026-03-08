# GMX Premium Auto-Register Tool

## Cấu trúc thư mục

```
gmx-premium/
├── index.js              ← Tool chính
├── package.json
├── mailchinh.txt         ← Danh sách GMX accounts
├── paypal.txt            ← Danh sách PayPal accounts  
├── streetDE.txt          ← Tên đường Đức
├── cityDE.txt            ← Tên thành phố Đức
├── postDE.txt            ← Mã bưu chính Đức
├── numberphoneDE.txt     ← Số điện thoại Đức
├── output.txt            ← Kết quả thành công (tự tạo)
└── failed.txt            ← Kết quả thất bại (tự tạo)
```

## Cài đặt

```bash
npm install
npx playwright install chromium
```

## Format file input

### mailchinh.txt
```
email@gmx.de|password
email2@gmx.de|password2
```

### paypal.txt
```
email@paypal.com|password|2FA_SECRET
email2@paypal.com|password2|2FA_SECRET2
```
> 2FA_SECRET là chuỗi key từ Google Authenticator (dạng: ZEBH AX45 HP6D 6UZK)

### streetDE.txt
```
Hauptstrasse
Schulgasse
Bergweg
```

### cityDE.txt
```
Berlin
Hamburg
München
```

### postDE.txt
```
10115
20095
80331
```

### numberphoneDE.txt
```
1511234567
1601234567
1701234567
```
> Không cần +49, tool tự thêm

## Config

Mở `index.js`, sửa phần CONFIG:

```js
const config = {
  PROXY_GMX:    { server: '127.0.0.1:60001' },  // proxy cho GMX browser
  PROXY_PAYPAL: { server: '127.0.0.1:60006' },  // proxy cho PayPal browser
  TWO_FA: {
    API_URL: 'http://localhost:8080/totp'  // URL API lấy 2FA token
  },
};
```

### API 2FA
Tool gọi: `GET {API_URL}/{secret}` và expect response:
```json
{ "token": "123456" }
```

## Chạy

```bash
node index.js
```

## Output

### output.txt (thành công)
```
gmx_email|gmx_pass|paypal_email|paypal_pass|2fa_secret
```

### failed.txt (thất bại)
```
gmx_email|gmx_pass|LY_DO_LOI
```

## Logic xử lý lỗi

- **GDPR dialog** → tự động click "Abfrage nochmals anzeigen"
- **PayPal lỗi thẻ** → tự động thử PayPal tiếp theo trong danh sách
- **Timeout** → ghi vào failed.txt, tiếp tục account kế tiếp
- **Lỗi bất kỳ** → ghi vào failed.txt, không dừng toàn bộ tool
