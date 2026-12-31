const { chromium } = require('playwright');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({channel: 'chrome'});
    try {
        for (const [width, colorScheme] of [[1280, 'light'], [375, 'dark']]) {
            const page = await browser.newPage({ viewport: { width, height: 812 }, colorScheme });
            page.setDefaultTimeout(8000);
            page.on('pageerror', e => console.error(e.message));
            const response = await page.goto('http://localhost:4567/recent', {waitUntil:'domcontentloaded',timeout:30000});
            console.log(response.status(), width, page.url());
            const button = page.locator('[data-mode-toggle]:visible');
            const dark = colorScheme === 'dark';
            const check = async expected => {
                await page.waitForSelector('body.skin-' + (expected ? 'darkly' : 'noskin'));
                await button.waitFor();
                const label = expected ? 'تغییر به حالت روشن' : 'تغییر به حالت تیره';
                assert.equal(await button.getAttribute('aria-label'), label);
                assert.equal(await button.evaluate(el => el.dataset.bsOriginalTitle || el.title), label);
                const icon = button.locator(expected ? '.fa-sun' : '.fa-moon');
                const color = await icon.evaluate(el => getComputedStyle(el, '::before').color);
                assert.equal(color === 'rgb(255, 209, 102)', expected);
                assert.equal(await page.locator('[component="skinSwitcher"]').count(), 0);
                console.log(await button.boundingBox(), await page.locator('body').evaluate(el => getComputedStyle(el).backgroundColor));
            };
            await check(dark);
            await button.click();
            await check(!dark);
            await page.reload({waitUntil:'domcontentloaded'});
            await check(!dark);
            await button.click();
            await check(dark);
            await page.close();
        }
    } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });


