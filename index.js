const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");

// ================================================================
// CONFIG
// ================================================================
const config = {
  PROXY_GMX: { server: "127.0.0.1:60001" },
  PROXY_PAYPAL: { server: "127.0.0.1:60006" },
  TWO_FA: {
    API_URL: "https://2fa.live/tok", // https://2fa.live/tok/{secret}
  },
  TIMEOUT: 60000,
  DELAY: { MIN: 800, MAX: 2000 },
  FILES: {
    MAILCHINH: "mailchinh.txt",
    PAYPAL: "paypal.txt",
    STREET: "streetDE.txt",
    CITY: "cityDE.txt",
    POSTCODE: "postDE.txt",
    PHONE: "numberphoneDE.txt",
    OUTPUT: "output.txt",
    FAILED: "failed.txt",
  },
};

// ================================================================
// UTILS
// ================================================================
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function rand(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}
function randDelay() {
  return sleep(rand(config.DELAY.MIN, config.DELAY.MAX));
}
function readLines(file) {
  const p = path.join(__dirname, file);
  if (!fs.existsSync(p)) {
    console.error(`❌ File không tồn tại: ${file}`);
    return [];
  }
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}
function randItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function appendOutput(line) {
  fs.appendFileSync(path.join(__dirname, config.FILES.OUTPUT), line + "\n");
}
function appendFailed(line) {
  fs.appendFileSync(path.join(__dirname, config.FILES.FAILED), line + "\n");
}
function log(msg, type = "info") {
  const icons = { info: "→", ok: "✅", err: "❌", warn: "⚠️", step: "▶" };
  console.log(
    `[${new Date().toLocaleTimeString()}] ${icons[type] || "·"} ${msg}`,
  );
}

// ================================================================
// 2FA
// ================================================================
async function get2FAToken(secret) {
  log(`Lấy 2FA từ secret: ${secret.substring(0, 8)}...`);
  const cleanSecret = secret.replace(/\s/g, "");
  const url = `${config.TWO_FA.API_URL}/${cleanSecret}`;
  log(`2FA URL: ${url}`);
  const requester = url.startsWith("https") ? https : http;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("2FA timeout after 10s")),
      10000,
    );
    const req = requester.get(url, (res) => {
      log(`2FA HTTP status: ${res.statusCode}`);
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        clearTimeout(timeout);
        log(`2FA raw response: ${data}`);
        try {
          const json = JSON.parse(data);
          const token = json.token || json.code || json.otp || json.totp;
          if (!token) {
            reject(
              new Error("2FA: Không tìm thấy token trong response: " + data),
            );
            return;
          }
          log(`✓ 2FA token: ${token}`, "ok");
          resolve(token.toString());
        } catch (e) {
          reject(new Error("2FA Parse failed: " + data));
        }
      });
    });
    req.on("error", (err) => {
      clearTimeout(timeout);
      reject(new Error("2FA request error: " + err.message));
    });
    req.setTimeout(10000, () => {
      req.destroy();
      reject(new Error("2FA request timeout"));
    });
  });
}

// ================================================================
// LOAD DATA
// ================================================================
function loadData() {
  const mailLines = readLines(config.FILES.MAILCHINH);
  const paypalLines = readLines(config.FILES.PAYPAL);
  const streets = readLines(config.FILES.STREET);
  const cities = readLines(config.FILES.CITY);
  const postcodes = readLines(config.FILES.POSTCODE);
  const phones = readLines(config.FILES.PHONE);

  const gmxAccounts = mailLines
    .map((line) => {
      const [email, password] = line.split("|");
      return { email: email?.trim(), password: password?.trim() };
    })
    .filter((a) => a.email && a.password);

  const paypalAccounts = paypalLines
    .map((line) => {
      const parts = line.split("|");
      return {
        email: parts[0]?.trim(),
        password: parts[1]?.trim(),
        twofa: parts[2]?.trim(),
      };
    })
    .filter((a) => a.email && a.password);

  return { gmxAccounts, paypalAccounts, streets, cities, postcodes, phones };
}

// ================================================================
// BROWSER HELPERS
// ================================================================
async function newBrowser(proxy) {
  return await chromium.launch({
    headless: false,
    proxy: { server: proxy.server },
    args: ["--no-sandbox", "--disable-blink-features=AutomationControlled"],
  });
}

async function checkIP(proxy, label = "") {
  let browser;
  try {
    browser = await newBrowser(proxy);
    const page = await browser.newPage();
    await page.goto("https://api.ipify.org?format=json", {
      timeout: 15000,
      waitUntil: "domcontentloaded",
    });
    const body = await page.textContent("body");
    const ip = JSON.parse(body).ip;
    log(`[${label}] Current IP: ${ip}`, "ok");
    await browser.close();
    return ip;
  } catch (e) {
    if (browser)
      try {
        await browser.close();
      } catch (_) {}
    log(`[${label}] Proxy loi: ${e.message.split("\n")[0]}`, "err");
    return null;
  }
}

async function waitAndClick(page, selector, timeout = config.TIMEOUT) {
  await page.waitForSelector(selector, { timeout });
  await randDelay();
  await page.click(selector);
}
async function waitAndFill(page, selector, value, timeout = config.TIMEOUT) {
  await page.waitForSelector(selector, { timeout });
  await randDelay();
  await page.fill(selector, "");
  await page.type(selector, value, { delay: rand(50, 120) });
}

// ================================================================
// STEP 1: GMX - Đăng nhập và điền form
// ================================================================
async function stepGMX(gmxAccount, addressData) {
  log(`\n${"=".repeat(60)}`, "step");
  log(`GMX: ${gmxAccount.email}`, "step");

  const browser = await newBrowser(config.PROXY_GMX);
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // Check IP proxy GMX
    const gmxIP = await checkIP(config.PROXY_GMX, "GMX");
    if (!gmxIP) throw new Error("Proxy GMX lỗi: " + config.PROXY_GMX.server);

    log("Truy cập trang GMX Premium...");
    await page.goto(
      "https://shop.gmx.net/premium/top1_kasse_paypal/?execution=e1s1",
      { waitUntil: "domcontentloaded", timeout: config.TIMEOUT },
    );
    await sleep(3000);

    // Xử lý dialog GDPR — phải click TRƯỚC khi nhập email/pass
    // Dialog này chặn toàn bộ trang, nếu không click thì nút Weiter bị chặn
    log("Kiểm tra dialog GDPR...");
    try {
      // Race: chờ dialog #reminder HOẶC input#username xuất hiện trước
      await Promise.race([
        page.waitForSelector("#reminder", { timeout: 12000 }),
        page.waitForSelector("input#username", { timeout: 12000 }),
      ]);

      const reminderBtn = await page.$("#reminder");
      if (reminderBtn) {
        log('Phát hiện dialog GDPR → click "Abfrage nochmals anzeigen"');
        await randDelay();
        await page.click("#reminder");
        await sleep(2500);
        log("✓ Đã đóng dialog GDPR", "ok");
      } else {
        log("Không có dialog GDPR, tiếp tục...");
      }
    } catch (e) {
      log("Timeout kiểm tra dialog, tiếp tục...", "warn");
    }

    // Nhập email & password GMX
    log("Nhập email GMX...");
    await waitAndFill(page, "input#username", gmxAccount.email);
    log("Nhập password GMX...");
    await waitAndFill(page, "input#password", gmxAccount.password);

    // Click Weiter
    log("Click Weiter...");
    await waitAndClick(page, "button#button_id");

    // ✅ FIX: Chờ trang form địa chỉ bằng element Zusammenfassung thay vì waitForURL
    log("Chờ trang form địa chỉ...");
    await page.waitForFunction(
      () => {
        const h2s = Array.from(document.querySelectorAll("h2"));
        return h2s.some((h) => h.textContent.includes("Zusammenfassung"));
      },
      { timeout: config.TIMEOUT },
    );
    log("✓ Đã vào trang form địa chỉ (Zusammenfassung)", "ok");
    await sleep(2000);

    // Nhập địa chỉ ngẫu nhiên
    log(`Nhập địa chỉ: ${addressData.street}, ${addressData.city}`);
    await waitAndFill(page, "input#delivery_street", addressData.street);
    await waitAndFill(page, "input#delivery_city", addressData.city);
    await waitAndFill(page, "input#delivery_postcode", addressData.postcode);
    await waitAndFill(page, "input#delivery_mobile", addressData.phone);

    // Click Kaufen
    log("Click Kaufen...");
    await waitAndClick(page, 'button[data-submit-type="sendCustomerForm"]');

    // Chờ redirect sang PayPal
    log("Chờ redirect sang PayPal...");
    await page.waitForSelector('img[alt="PayPal Logo"]', { timeout: 60000 });

    const paypalUrl = page.url();
    log(`✓ Lấy được PayPal URL: ${paypalUrl}`, "ok");

    return { browser, context, page, paypalUrl };
  } catch (err) {
    log(`Lỗi GMX step: ${err.message}`, "err");
    await browser.close();
    throw err;
  }
}

// ================================================================
// STEP 2: PayPal - Đăng nhập + 2FA + Xác nhận
// ================================================================
async function stepPayPal(paypalUrl, paypalAccount) {
  log(`\nPayPal: ${paypalAccount.email}`, "step");

  const ppBrowser = await newBrowser(config.PROXY_PAYPAL);
  const ppContext = await ppBrowser.newContext();
  const ppPage = await ppContext.newPage();

  try {
    // Check IP proxy PayPal
    const ppIP = await checkIP(config.PROXY_PAYPAL, "PayPal");
    if (!ppIP) {
      await ppBrowser.close();
      throw new Error("Proxy PayPal lỗi: " + config.PROXY_PAYPAL.server);
    }

    log("Mở trang PayPal...");
    await ppPage.goto(paypalUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.TIMEOUT,
    });
    await sleep(3000);

    // Nhập email PayPal
    log("Nhập email PayPal...");
    await waitAndFill(ppPage, "input#email", paypalAccount.email);
    await waitAndClick(
      ppPage,
      'button[data-atomic-wait-intent="Submit_Email"]',
    );
    await sleep(3000);

    // Nhập password PayPal
    log("Nhập password PayPal...");
    await waitAndFill(ppPage, "input#password", paypalAccount.password);
    try {
      await waitAndClick(ppPage, 'button[id="btnLogin"]', 8000);
    } catch (e) {
      await ppPage.keyboard.press("Enter");
    }
    await sleep(4000);

    // 2FA
    log("Xử lý 2FA...");
    const token = await get2FAToken(paypalAccount.twofa);
    for (let i = 0; i < 6; i++) {
      const digit = token[i] || "0";
      await ppPage.waitForSelector(`input#ci-otpCode-${i}`, { timeout: 15000 });
      await randDelay();
      await ppPage.fill(`input#ci-otpCode-${i}`, digit);
    }
    await sleep(500);

    log("Submit 2FA...");
    await waitAndClick(ppPage, "button#securityCodeSubmit");
    await sleep(4000);

    // Kiểm tra lỗi thẻ trên trang billing
    const urlAfter2FA = ppPage.url();
    if (urlAfter2FA.includes("billing")) {
      try {
        const errMsg = await ppPage.$('div[data-ppui-info="body-text_6.3.3"]');
        if (errMsg) {
          const txt = await errMsg.textContent();
          if (
            txt.includes("không thể ủy quyền") ||
            txt.includes("authorize") ||
            txt.includes("card")
          ) {
            log("PayPal báo lỗi thẻ!", "warn");
            await ppBrowser.close();
            return { success: false, reason: "card_error" };
          }
        }
      } catch (e) {}
    }

    // Đồng ý và tiếp tục
    try {
      log("Tìm nút đồng ý...");
      await waitAndClick(ppPage, "button#consentButton", 15000);
      await sleep(3000);
    } catch (e) {
      log("Không tìm thấy nút đồng ý, kiểm tra URL...", "warn");
    }

    // Chờ redirect về GMX
    log("Chờ redirect về GMX...");
    try {
      await ppPage.waitForFunction(
        () => window.location.href.includes("gmx.net"),
        { timeout: 30000 },
      );
    } catch (e) {
      await sleep(5000);
    }

    const ottUrl = ppPage.url();
    log(`OTT URL: ${ottUrl}`);

    if (!ottUrl.includes("gmx.net")) {
      await ppBrowser.close();
      return { success: false, reason: "no_redirect", url: ottUrl };
    }

    log(`✓ Lấy được OTT URL`, "ok");
    await ppBrowser.close();
    return { success: true, ottUrl };
  } catch (err) {
    log(`Lỗi PayPal step: ${err.message}`, "err");
    await ppBrowser.close();
    throw err;
  }
}

// ================================================================
// STEP 3: Hoàn tất trên GMX browser
// ================================================================
async function stepGMXFinish(gmxPage, ottUrl) {
  log("\nHoàn tất trên GMX...", "step");
  try {
    log(`Truy cập OTT URL...`);
    await gmxPage.goto(ottUrl, {
      waitUntil: "domcontentloaded",
      timeout: config.TIMEOUT,
    });
    await sleep(5000);

    const successEl = await gmxPage.waitForSelector(
      "section.message.big.success",
      { timeout: 30000 },
    );
    if (successEl) {
      log("✓ ĐĂNG KÝ THÀNH CÔNG!", "ok");
      try {
        await waitAndClick(gmxPage, 'a[href="https://www.gmx.net/"]', 10000);
      } catch (e) {
        log("Không tìm thấy nút Weiter, nhưng đã thành công", "warn");
      }
      return true;
    }
  } catch (err) {
    log(`Lỗi finish step: ${err.message}`, "err");
    return false;
  }
}

// ================================================================
// PROCESS 1 GMX ACCOUNT
// ================================================================
async function processAccount(gmxAccount, data, paypalList, usedPaypalIndex) {
  const { streets, cities, postcodes, phones } = data;
  const addressData = {
    street: randItem(streets),
    city: randItem(cities),
    postcode: randItem(postcodes),
    phone: "+49" + randItem(phones).replace(/^\+49/, "").replace(/^0/, ""),
  };

  let gmxBrowserRef = null;
  let gmxPageRef = null;

  try {
    const { browser, context, page, paypalUrl } = await stepGMX(
      gmxAccount,
      addressData,
    );
    gmxBrowserRef = browser;
    gmxPageRef = page;

    let ottUrl = null;
    let usedPaypal = null;

    for (let i = usedPaypalIndex; i < paypalList.length; i++) {
      const paypal = paypalList[i];
      log(`\nThử PayPal ${i + 1}/${paypalList.length}: ${paypal.email}`);

      try {
        const result = await stepPayPal(paypalUrl, paypal);

        if (result.success) {
          ottUrl = result.ottUrl;
          usedPaypal = { ...paypal, index: i };
          break;
        } else if (result.reason === "card_error") {
          log(`PayPal ${paypal.email} lỗi thẻ → thử PayPal tiếp theo`, "warn");
        } else {
          log(`PayPal ${paypal.email} thất bại: ${result.reason}`, "warn");
        }
      } catch (e) {
        log(`PayPal ${paypal.email} exception: ${e.message}`, "err");
        // Nếu lỗi proxy → dừng luôn, không thử PayPal tiếp theo vô ích
        if (
          e.message.includes("ERR_TUNNEL_CONNECTION_FAILED") ||
          e.message.includes("ERR_PROXY") ||
          e.message.includes("ERR_CONNECTION_REFUSED")
        ) {
          log(
            "Proxy PayPal lỗi — dừng thử PayPal, kiểm tra proxy 127.0.0.1:60006",
            "err",
          );
          break;
        }
      }
    }

    if (!ottUrl) {
      log("Tất cả PayPal đều thất bại!", "err");
      appendFailed(`${gmxAccount.email}|${gmxAccount.password}|NO_PAYPAL`);
      await browser.close();
      return { success: false };
    }

    const success = await stepGMXFinish(gmxPageRef, ottUrl);

    if (success) {
      const output = `${gmxAccount.email}|${gmxAccount.password}|${usedPaypal.email}|${usedPaypal.password}|${usedPaypal.twofa}`;
      log(`OUTPUT: ${output}`, "ok");
      appendOutput(output);
      await gmxBrowserRef.close();
      return { success: true, usedPaypalIndex: usedPaypal.index };
    } else {
      appendFailed(`${gmxAccount.email}|${gmxAccount.password}|FINISH_FAILED`);
      await gmxBrowserRef.close();
      return { success: false };
    }
  } catch (err) {
    log(`Lỗi xử lý account ${gmxAccount.email}: ${err.message}`, "err");
    appendFailed(
      `${gmxAccount.email}|${gmxAccount.password}|ERROR:${err.message}`,
    );
    if (gmxBrowserRef) {
      try {
        await gmxBrowserRef.close();
      } catch (e) {}
    }
    return { success: false };
  }
}

// ================================================================
// MAIN
// ================================================================
async function main() {
  console.log("=".repeat(60));
  console.log("  GMX PREMIUM AUTO-REGISTER TOOL");
  console.log("=".repeat(60));

  const data = loadData();
  const { gmxAccounts, paypalAccounts } = data;

  if (!gmxAccounts.length) {
    log("Không có tài khoản GMX!", "err");
    return;
  }
  if (!paypalAccounts.length) {
    log("Không có tài khoản PayPal!", "err");
    return;
  }
  if (!data.streets.length) {
    log("Không có file streetDE.txt!", "err");
    return;
  }
  if (!data.cities.length) {
    log("Không có file cityDE.txt!", "err");
    return;
  }
  if (!data.postcodes.length) {
    log("Không có file postDE.txt!", "err");
    return;
  }
  if (!data.phones.length) {
    log("Không có file numberphoneDE.txt!", "err");
    return;
  }

  log(`✓ Loaded ${gmxAccounts.length} GMX accounts`, "ok");
  log(`✓ Loaded ${paypalAccounts.length} PayPal accounts`, "ok");

  let stats = { success: 0, failed: 0 };
  let paypalIndex = 0;

  for (let i = 0; i < gmxAccounts.length; i++) {
    const gmxAccount = gmxAccounts[i];
    log(
      `\n[${"=".repeat(20)}] Account ${i + 1}/${gmxAccounts.length} [${"=".repeat(20)}]`,
    );

    const result = await processAccount(
      gmxAccount,
      data,
      paypalAccounts,
      paypalIndex,
    );

    if (result.success) {
      stats.success++;
      // Mỗi PayPal dùng 1 lần: uncomment dòng dưới
      // if (result.usedPaypalIndex !== undefined) paypalIndex = result.usedPaypalIndex + 1;
    } else {
      stats.failed++;
    }

    log(`\nStats: ✅ ${stats.success} | ❌ ${stats.failed}`, "info");

    if (i < gmxAccounts.length - 1) {
      const delay = rand(3000, 6000);
      log(`Chờ ${delay}ms trước account tiếp theo...`);
      await sleep(delay);
    }
  }

  console.log("\n" + "=".repeat(60));
  console.log(`  HOÀN TẤT`);
  console.log(`  Thành công: ${stats.success}`);
  console.log(`  Thất bại:   ${stats.failed}`);
  console.log(`  Output:     ${config.FILES.OUTPUT}`);
  console.log("=".repeat(60));
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
