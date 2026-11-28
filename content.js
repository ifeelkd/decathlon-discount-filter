(() => {
    let threshold = 65;
    let enabled = true;
    let hideSold = true;
    let cart = {};
    let extraUrls = [];
    let scanLog = [];
    const LOG = (...a) => console.log("[DCF]", ...a);
    const esc = (s) =>
        String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const safeStorageSet = (d) => { try { chrome.storage.local.set(d); } catch (e) { LOG("storage error", e); } };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const fmt = (n) => (n ? "₹" + n.toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "");

    const PID_RE = /\/p\/(\d+)(?:[\/?#]|$)/;
    const SALE_RE = /sale|deal|clearance|last-chance|lowest|upto|up-to|offer|bonanza|festive|price-drop|\bdrop\b/i;
    const TAG_RE =
        /^(clearance|drop|new|new arrival|only\s?online|limited\s?stock|today'?s deal|top\s?rated|best\s?seller|bestseller|sale|exclusive|add to cart|notify me|out of stock|sold out)$/i;

    const fetchDoc = async (url) => {
        const r = await fetch(url, { credentials: "include" });
        if (!r.ok) throw new Error("HTTP " + r.status);
        return new DOMParser().parseFromString(await r.text(), "text/html");
    };

    // ---------- reading a product card ----------
    function textLines(el) {
        const out = [];
        const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
            const t = (n.nodeValue || "").replace(/\s+/g, " ").trim();
            if (t) out.push(t);
        }
        return out;
    }

    function extractImg(card) {
        const abs = (u) => {
            try { return new URL(u, location.href).href; } catch { return ""; }
        };
        const cands = [];
        card.querySelectorAll("img, source").forEach((el) => {
            const meta = (el.getAttribute("alt") || "") + " " + (el.className || "");
            ["src", "data-src", "data-original", "data-lazy-src", "srcset", "data-srcset"].forEach((attr) => {
                const v = el.getAttribute(attr);
                if (!v) return;
                const urls = v.split(",").map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
                const u = /srcset/.test(attr) ? urls[urls.length - 1] : urls[0];
                if (!u || u.startsWith("data:")) return;
                cands.push({ u: abs(u), meta });
            });
        });
        let best = "", bestScore = -Infinity;
        cands.forEach(({ u, meta }) => {
            let s = 0;
            if (/\.svg(\?|$)/i.test(u)) s -= 100;
            if (/sale|badge|tag|label|icon|logo|sticker|flag|ribbon|offer|clearance/i.test(u + " " + meta)) s -= 50;
            if (/mediadecathlon\.com\/p\d+/i.test(u)) s += 50;
            if (/\.(jpe?g|webp)(\?|$)/i.test(u)) s += 10;
            if (s > bestScore) { bestScore = s; best = u; }
        });
        return bestScore >= -10 ? best : "";
    }

    function parseCard(a) {
        const lines = textLines(a);
        const joined = lines.join(" ");
        const noMrp = joined.replace(/MRP\s*₹\s*[\d,]+(?:\.\d+)?/gi, "");
        const toN = (m) => (m ? parseFloat(m[1].replace(/,/g, "")) : 0);
        const sale = toN(noMrp.match(/₹\s*([\d,]+(?:\.\d+)?)/));
        const mrp = toN(joined.match(/MRP\s*₹\s*([\d,]+(?:\.\d+)?)/i));
        const lm = joined.match(/(\d{1,2})\s*%\s*off/i);
        let disc = 0;
        if (lm) disc = parseInt(lm[1], 10);
        else if (mrp > sale && sale > 0) disc = Math.round((1 - sale / mrp) * 100);

        const cut = lines.findIndex((l) => /₹/.test(l));
        const head = (cut >= 0 ? lines.slice(0, cut) : lines).filter(
            (l) => !TAG_RE.test(l) && !/^\d+(?:\.\d+)?k?$/i.test(l) && !/^\+\d+$/.test(l)
        );
        const name = [...head].sort((x, y) => y.length - x.length)[0] || "";
        const brand = head.find((l) => l !== name && l.length <= 24) || "";
        const soldOut = !/add to cart/i.test(joined) && /out of stock|sold out|notify|unavailable|coming soon/i.test(joined);
        return { sale, mrp, disc, name, brand, soldOut };
    }

    function toProduct(id, a, src) {
        const c = parseCard(a);
        if (!c.sale || !c.name) return null;
        let href = "";
        try { href = new URL(a.getAttribute("href"), location.origin).href; } catch { return null; }
        return {
            id,
            src,
            href,
            img: extractImg(a),
            brand: c.brand,
            name: c.name,
            sale: fmt(c.sale),
            norm: c.mrp > c.sale ? fmt(c.mrp) : "",
            saleN: c.sale,
            disc: c.disc,
            soldOut: c.soldOut,
        };
    }

    function productsFrom(root) {
        const best = new Map();
        root.querySelectorAll('a[href*="/p/"]').forEach((a) => {
            if (a.closest("#dcf-overlay")) return;
            const m = (a.getAttribute("href") || "").match(PID_RE);
            if (!m) return;
            const len = (a.textContent || "").length;
            const cur = best.get(m[1]);
            if (!cur || len > cur.len) best.set(m[1], { a, len });
        });
        return [...best.entries()].map(([id, v]) => ({ id, a: v.a }));
    }

    const expectedTotal = (doc) => {
        const m = ((doc.body && doc.body.textContent) || "").match(/(\d[\d,]*)\s*items/i);
        return m ? parseInt(m[1].replace(/,/g, ""), 10) : 0;
    };

    // ---------- in-page filter (normal Decathlon listing pages) ----------
    function apply() {
        try {
            if (document.getElementById("dcf-overlay")) return;
            if (PID_RE.test(location.pathname)) return; // never touch product pages
            if (/\/(cart|checkout|orders?|account|wishlist|my-account|login)/i.test(location.pathname)) return; // never touch cart / checkout
            const list = productsFrom(document);
            if (list.length < 4) return; // not a listing page
            list.forEach(({ a }) => {
                if (a.closest('header, nav, footer, dialog, [role="dialog"], [aria-modal="true"], aside, [class*="cart" i], [class*="mini-cart" i], #dcf-panel')) return;
                let card = a.closest("li, article");
                // only hide a container that holds exactly this one product
                if (!card || productsFrom(card).length !== 1) card = a;
                const p = parseCard(a);
                const disc = (p && p.disc) || 0;
                card.style.display = !enabled || disc >= threshold ? "" : "none";
            });
        } catch (e) {
            LOG("apply error", e);
        }
    }

    // ---------- crawler ----------
    async function discoverSaleUrls() {
        const urls = new Map();
        const add = (href, label) => {
            try {
                const u = new URL(href, location.origin);
                if (u.origin !== location.origin || !/^\/c\//.test(u.pathname)) return;
                u.search = "";
                u.hash = "";
                if (!urls.has(u.href)) urls.set(u.href, label || "");
            } catch { }
        };
        add(`${location.origin}/c/last-chance-lowest-prices-618810`, "Decathlon Sale");
        const scan = (doc) =>
            doc.querySelectorAll('a[href*="/c/"]').forEach((a) => {
                const href = a.getAttribute("href") || "";
                const txt = (a.textContent || "").trim();
                if (SALE_RE.test(href) || SALE_RE.test(txt)) add(href, txt.slice(0, 40));
            });
        scan(document);
        try { scan(await fetchDoc(location.origin + "/")); } catch (e) { LOG("home fetch failed", e); }
        LOG("sale collections found:", urls.size, [...urls.keys()]);
        return [...urls.entries()].slice(0, 40);
    }

    const MODES = [
        (u, n, i) => { u.searchParams.set("from", String(n)); u.searchParams.set("size", "60"); },
        (u, n, i) => u.searchParams.set("page", String(i + 1)),
        (u, n, i) => u.searchParams.set("offset", String(n)),
        (u, n, i) => u.searchParams.set("start", String(n)),
        (u, n, i) => u.searchParams.set("pageNo", String(i + 1)),
    ];
    const MODE_NAMES = ["from/size", "page", "offset", "start", "pageNo"];
    let pagingMode = -1;

    function addFromDoc(doc, local, products, src) {
        let fresh = 0;
        productsFrom(doc).forEach(({ id, a }) => {
            if (!local.has(id)) { local.add(id); fresh++; }
            if (!products.has(id)) {
                const p = toProduct(id, a, src);
                if (p) products.set(id, p);
            }
        });
        return fresh;
    }

    async function crawlListing(url, label, products, onProgress) {
        const local = new Set();
        let pages = 0, expected = 0, mode = "", note = "";
        try {
            const doc = await fetchDoc(url);
            pages++;
            expected = expectedTotal(doc);
            addFromDoc(doc, local, products, url);
            onProgress(products.size);
            const need = () => (expected ? local.size < expected : true);

            if (local.size && need()) {
                const tryMode = async (m, i) => {
                    const u = new URL(url);
                    MODES[m](u, local.size, i);
                    const d = await fetchDoc(u.href);
                    pages++;
                    return addFromDoc(d, local, products, url);
                };
                let i = 1;
                if (pagingMode < 0) {
                    for (let m = 0; m < MODES.length; m++) {
                        let f = 0;
                        try { f = await tryMode(m, i); } catch { }
                        if (f > 0) { pagingMode = m; i++; break; }
                    }
                }
                if (pagingMode >= 0) {
                    for (; i < 150 && need(); i++) {
                        let f = 0;
                        try { f = await tryMode(pagingMode, i); } catch { break; }
                        onProgress(products.size);
                        if (!f) break;
                    }
                    mode = MODE_NAMES[pagingMode];
                } else {
                    note = "couldn't find a way to load more";
                }
            }
            if (expected && local.size < expected) note = (note ? note + " · " : "") + `loaded ${local.size} of ${expected}`;
        } catch (e) {
            note = String((e && e.message) || e);
            LOG("listing failed", url, e);
        }
        scanLog.push({ url, label, found: local.size, expected, pages, mode, note });
        onProgress(products.size);
    }

    async function liveHarvest(products, onProgress) {
        const grab = () => {
            const list = productsFrom(document);
            list.forEach(({ id, a }) => {
                if (!products.has(id)) {
                    const p = toProduct(id, a, "this page (scrolled)");
                    if (p) products.set(id, p);
                }
            });
            return list.length;
        };
        const expected = expectedTotal(document);
        const startY = window.scrollY;
        let last = -1, stable = 0, n = 0;
        for (let i = 0; i < 400; i++) {
            n = grab();
            onProgress(products.size, `Scrolling the page to load everything… ${n}${expected ? " of " + expected : ""}`);
            if (expected && n >= expected) break;
            const btn = [...document.querySelectorAll("button, a")].find(
                (b) => !b.closest("#dcf-overlay") && /^(load|show|view)\s*more/i.test((b.textContent || "").trim())
            );
            if (btn) btn.click();
            window.scrollTo(0, document.documentElement.scrollHeight);
            await sleep(1200);
            if (n === last) { if (++stable >= 4) break; } else { stable = 0; last = n; }
        }
        n = grab();
        window.scrollTo(0, startY);
        scanLog.push({ url: "this page (scrolled)", label: "", found: n, expected, pages: 0, mode: "scroll", note: "" });
        onProgress(products.size);
    }

    async function crawlAll(onProgress) {
        const products = new Map();
        scanLog = [];
        const list = await discoverSaleUrls();
        extraUrls.forEach((u) => { if (!list.some((x) => x[0] === u)) list.push([u, "added by you"]); });
        let i = 0;
        const worker = async () => {
            while (i < list.length) {
                const [url, label] = list[i++];
                await crawlListing(url, label, products, (n) => onProgress(n));
            }
        };
        await Promise.all([worker(), worker(), worker()]);

        if (/^\/c\//.test(location.pathname)) {
            const here = scanLog.find((r) => r.url === location.origin + location.pathname);
            if (!here || (here.expected && here.found < here.expected)) await liveHarvest(products, onProgress);
        }
        return products;
    }

    // ---------- product page info: image, sizes, stock ----------
    const DKT_HEADERS = {
        channel: "WEB",
        tenant: "b2c",
        version: "1.0.0",
        "xd-key": "GGHHyT5TGShTREbvGHKKdfERWTMplcsdTTe1aet",
        "application-name": "decashop",
    };

    const isSizeLabel = (s) =>
        s.length > 0 && s.length <= 24 && !/%|₹|\boff\b|colou?r/i.test(s) &&
        (/^(?:[2-5]?x{0,2}[sl]|m|xs|xxs|one size|free size|unique|no size)(?:\s?[\/\-]\s?\S+)?$/i.test(s) || /\d/.test(s));

    async function fetchInfoApi(pid) {
        const origin = location.origin || "https://www.decathlon.in";
        const pUrl = `${origin}/services/api/v1/product/${pid}?isOfferActive=true`;
        const sUrl = `${origin}/services/api/v2/fulfiller/product-stock/${pid}`;

        const [pRes, sRes] = await Promise.allSettled([
            fetch(pUrl, { headers: DKT_HEADERS, credentials: "include" }).then((r) => (r.ok ? r.json() : null)),
            fetch(sUrl, {
                method: "POST",
                headers: { ...DKT_HEADERS, "Content-Type": "application/json" },
                body: "{}",
                credentials: "include",
            }).then((r) => (r.ok ? r.json() : null)),
        ]);

        const pJson = pRes.status === "fulfilled" ? pRes.value : null;
        const sJson = sRes.status === "fulfilled" ? sRes.value : null;

        if (!pJson || !pJson.data || !pJson.data[0]) {
            throw new Error("No product data from API");
        }

        const pData = pJson.data[0];
        const sData = sJson && sJson.data && sJson.data[0] ? sJson.data[0] : null;

        let img = "";
        if (Array.isArray(pData.media) && pData.media.length) {
            const hero = pData.media.find((m) => m.isHero) || pData.media[0];
            if (hero && hero.url) img = hero.url;
        }

        const stockMap = new Map();
        if (sData && Array.isArray(sData.article)) {
            sData.article.forEach((a) => {
                const inStk = !!(a.isStock && (a.quantity === undefined || a.quantity > 0));
                stockMap.set(String(a.articleId), inStk);
            });
        }

        const sizes = [];
        const seen = new Set();
        const articles = Array.isArray(pData.articles) ? pData.articles : [];

        articles.forEach((art) => {
            const aid = String(art.articleId || "");
            const val = (art.value || "").trim();
            const bv = (art.brandValue || "").trim();
            let label = val || bv;
            if (/^no\s*size$/i.test(label)) label = "One Size";
            if (!label || seen.has(label)) return;
            seen.add(label);

            let available = true;
            if (stockMap.has(aid)) {
                available = stockMap.get(aid);
            } else if (art.isDiscontinued) {
                available = false;
            } else if (art.stockNotification && art.stockNotification.notify) {
                available = false;
            } else if (pData.inStock === false) {
                available = false;
            }

            const title = bv && bv !== val && !/^no\s*size$/i.test(bv) ? bv : "";
            const sellerId = (pData.sellerInfo && pData.sellerInfo.sellerId) || "Decathlon";

            sizes.push({
                label,
                title,
                articleId: aid ? Number(aid) : null,
                sellerId,
                available,
            });
        });

        const overallInStock = pData.inStock !== false && (!sData || sData.isStock !== false);
        const soldOut = !overallInStock || (sizes.length > 0 && sizes.every((x) => !x.available));
        const defaultArticleId = articles[0] && articles[0].articleId ? Number(articles[0].articleId) : null;
        const sellerId = (pData.sellerInfo && pData.sellerInfo.sellerId) || "Decathlon";

        return { img, sizes, soldOut, ok: true, defaultArticleId, sellerId };
    }

    function sizesFromSvelteDoc(doc) {
        const out = [];
        const seen = new Set();
        doc.querySelectorAll("script").forEach((s) => {
            const text = s.textContent || "";
            if (!text.includes("articles")) return;
            const m = text.match(/articles\s*[:=]\s*(\[\{.*?\}\])\s*[,;]/);
            if (!m) return;
            const chunks = m[1].split(/\{order:\d+,?/);
            chunks.forEach((chunk) => {
                if (!chunk.trim()) return;
                const valM = chunk.match(/value\s*:\s*"([^"]+)"/);
                const bvM = chunk.match(/brandValue\s*:\s*"([^"]+)"/);
                const aidM = chunk.match(/articleId\s*:\s*(\d+)/);
                if (valM) {
                    let val = valM[1].trim();
                    const bv = bvM ? bvM[1].trim() : "";
                    if (/^no\s*size$/i.test(val)) val = "One Size";
                    if (!val || seen.has(val)) return;
                    seen.add(val);
                    const notif = /notify\s*:\s*true/.test(chunk);
                    const isDisc = /isDiscontinued\s*:\s*true/.test(chunk);
                    const title = bv && bv !== val && !/^no\s*size$/i.test(bv) ? bv : "";
                    out.push({
                        label: val,
                        title,
                        articleId: aidM ? Number(aidM[1]) : null,
                        sellerId: "Decathlon",
                        available: !notif && !isDisc
                    });
                }
            });
        });
        return out;
    }

    function sizesFromLdJson(doc) {
        const out = [];
        const seen = new Set();
        doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
            try {
                const data = JSON.parse(s.textContent || "");
                if (data && data["@type"] === "Product" && Array.isArray(data.size)) {
                    data.size.forEach((sz) => {
                        const str = String(sz).trim();
                        if (str && !seen.has(str)) {
                            seen.add(str);
                            out.push({ label: str, title: "", articleId: null, sellerId: "Decathlon", available: true });
                        }
                    });
                }
            } catch { }
        });
        return out;
    }

    function sizesFromDom(doc) {
        const sel =
            '[data-testid*="size" i] li, [data-testid*="size" i] button, [class*="size" i] li, ' +
            '[class*="size" i] button, [class*="size" i] label, [role="radio"]';
        const seen = new Map();
        doc.querySelectorAll(sel).forEach((el) => {
            const text = (el.textContent || "").replace(/\s+/g, " ").trim();
            if (!isSizeLabel(text) || seen.has(text)) return;
            const off =
                el.disabled ||
                el.getAttribute("aria-disabled") === "true" ||
                /disabled|unavailable|sold|out-of-stock|outofstock|strike/i.test(el.className || "") ||
                /out of stock|sold out/i.test(el.getAttribute("aria-label") || "") ||
                !!el.querySelector("[disabled],[aria-disabled='true']");
            seen.set(text, { label: text, title: "", articleId: null, sellerId: "Decathlon", available: !off });
        });
        return [...seen.values()].slice(0, 40);
    }

    function parseProductPage(doc) {
        const og = doc.querySelector('meta[property="og:image"]');
        const img = (og && og.getAttribute("content")) || extractImg(doc.body);
        let sizes = sizesFromSvelteDoc(doc);
        if (!sizes.length) sizes = sizesFromLdJson(doc);
        if (!sizes.length) sizes = sizesFromDom(doc);
        const defAid = (sizes[0] && sizes[0].articleId) || null;
        return {
            img,
            sizes,
            soldOut: sizes.length ? sizes.every((x) => !x.available) : null,
            ok: true,
            defaultArticleId: defAid,
            sellerId: "Decathlon"
        };
    }

    const infoCache = new Map();
    const waiting = new Map();
    const queue = [];
    let active = 0;

    function getInfo(href, cb, prio) {
        if (infoCache.has(href)) return cb(infoCache.get(href));
        if (waiting.has(href)) {
            waiting.get(href).push(cb);
            if (prio) {
                const i = queue.indexOf(href);
                if (i > 0) { queue.splice(i, 1); queue.unshift(href); }
            }
            return;
        }
        waiting.set(href, [cb]);
        if (prio) queue.unshift(href); else queue.push(href);
        pump();
    }

    function pump() {
        while (active < 6 && queue.length) {
            const href = queue.shift();
            active++;
            (async () => {
                let info = { img: "", sizes: [], soldOut: null, ok: false };
                const m = href.match(PID_RE) || href.match(/(\d{6,})/);
                if (m && m[1]) {
                    try {
                        info = await fetchInfoApi(m[1]);
                    } catch (e) {
                        LOG("API fetch failed for", m[1], e);
                    }
                }
                if (!info.ok) {
                    try {
                        info = parseProductPage(await fetchDoc(href));
                    } catch (e) {
                        LOG("HTML fallback failed for", href, e);
                    }
                }
                if (info.ok) infoCache.set(href, info);
                (waiting.get(href) || []).forEach((f) => f(info));
                waiting.delete(href);
                active--;
                pump();
            })();
        }
    }

    // ---------- wishlist / cart storage & website sync ----------
    const saveLists = () => {
        try {
            if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
                chrome.storage.local.set({ dc_cart: cart }, () => {
                    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                        /* ignore context invalidation errors */
                    }
                });
            }
        } catch (e) {
            LOG("Storage saveLists error", e);
        }
    };

    function toggleIn(map, p) {
        if (!p || !p.id) return;
        if (map[p.id]) delete map[p.id];
        else map[p.id] = { ...p, added: Date.now() };
        saveLists();
    }

    function getCookie(name) {
        try {
            const v = document.cookie.match("(^|;)\\s*" + name + "\\s*=\\s*([^;]+)");
            return v ? decodeURIComponent(v[2]) : "";
        } catch {
            return "";
        }
    }

    function setCookie(name, val) {
        try {
            const exp = new Date(Date.now() + 365 * 864e5).toUTCString();
            document.cookie = `${name}=${encodeURIComponent(val)}; expires=${exp}; path=/; SameSite=Lax;`;
        } catch (e) {
            LOG("setCookie failed", name, e);
        }
    }

    async function syncWebsiteCart(pid, item, sizeObj) {
        if (!pid) return false;
        let articleId = sizeObj && sizeObj.articleId ? Number(sizeObj.articleId) : (item && item.articleId ? Number(item.articleId) : null);
        let sellerId = (sizeObj && sizeObj.sellerId) || (item && item.sellerId) || "Decathlon";

        // If articleId is missing, resolve it via product API
        if (!articleId) {
            try {
                const apiInfo = await fetchInfoApi(pid);
                if (apiInfo && apiInfo.sizes && apiInfo.sizes.length) {
                    const targetSize = (item && item.size) || (sizeObj && sizeObj.label);
                    const match = (targetSize && apiInfo.sizes.find((s) => s.label === targetSize)) || apiInfo.sizes.find((s) => s.available) || apiInfo.sizes[0];
                    if (match && match.articleId) {
                        articleId = Number(match.articleId);
                        if (match.sellerId) sellerId = match.sellerId;
                    }
                } else if (apiInfo && apiInfo.defaultArticleId) {
                    articleId = Number(apiInfo.defaultArticleId);
                    if (apiInfo.sellerId) sellerId = apiInfo.sellerId;
                }
            } catch (e) {
                LOG("Could not resolve articleId for cart addition", pid, e);
            }
        }

        if (!articleId) {
            LOG("No articleId found to add to Decathlon website cart", pid);
            return false;
        }

        try {
            const origin = location.origin || "https://www.decathlon.in";
            const cartId = getCookie("dkt_cartId") || "";
            const pincode = getCookie("dkt_pincode") || "560001";
            const endpoint = `${origin}/services/be/cart/v10/cart?cartId=${encodeURIComponent(cartId)}&channel=WEB&storeId=`;

            const payload = {
                appBuildVersion: "2.0",
                cartLines: [{
                    itemCode: Number(articleId),
                    lineType: "DELIVERY",
                    modelCode: String(pid),
                    quantity: 1,
                    sellerId: sellerId,
                    isDecathlon: true
                }],
                postalCode: pincode,
                channel: "WEB",
                catchment: null
            };

            const headers = {
                ...DKT_HEADERS,
                "Content-Type": "application/json",
                "session-id": getCookie("dkt_sessionId") || "",
                "visitor-id": getCookie("dkt_visitorId") || "",
                "cohort-session-id": getCookie("dkt_cohortSessionId") || ""
            };

            const res = await fetch(endpoint, {
                method: "POST",
                credentials: "include",
                headers,
                body: JSON.stringify(payload)
            });

            if (!res.ok) {
                const errTxt = await res.text().catch(() => "");
                LOG("Website cart addition HTTP error:", res.status, errTxt);
                return false;
            }

            const resJson = await res.json().catch(() => null);
            if (resJson && (resJson.status || resJson.cartId || (resJson.data && resJson.data.cartId))) {
                const data = (resJson.data && typeof resJson.data === "object") ? resJson.data : resJson;
                const newCartId = data.cartId || resJson.cartId;
                if (newCartId && !getCookie("dkt_cartId")) {
                    setCookie("dkt_cartId", newCartId);
                }
                setCookie("dkt_sportyRewardsManualToggle", JSON.stringify({ status: true, timestamp: Date.now(), isManual: false }));
                LOG("Product added to Decathlon website cart:", pid, "article:", articleId, "cartId:", newCartId || cartId);

                // Update website header cart count if present
                try {
                    const totalCount = data.totalLineCount || resJson.totalLineCount;
                    if (totalCount !== undefined) {
                        document.querySelectorAll('a[href*="/cart"] span, [data-testid*="cart" i] span').forEach((el) => {
                            if (/^\d+$/.test(el.textContent.trim())) el.textContent = String(totalCount);
                        });
                    }
                } catch { }
                return true;
            } else {
                LOG("Website cart API returned non-success:", resJson);
                return false;
            }
        } catch (err) {
            LOG("Website cart sync failed:", err);
            return false;
        }
    }

    // ---------- overlay UI ----------
    const BLUE = "#3643ba";

    function injectSliderStyle() {
        if (document.getElementById("dcf-style")) return;
        const st = document.createElement("style");
        st.id = "dcf-style";
        st.textContent =
            ".dcf-range{-webkit-appearance:none;appearance:none;background:transparent;height:16px;margin:0;cursor:pointer;--p:0%}" +
            ".dcf-range:focus{outline:none}" +
            ".dcf-range::-webkit-slider-runnable-track{box-sizing:border-box;height:8px;border:1px solid #000;border-radius:0;" +
            "background:linear-gradient(to right,#000 0,#000 var(--p),#fff var(--p),#fff 100%)}" +
            ".dcf-range::-webkit-slider-thumb{-webkit-appearance:none;box-sizing:border-box;width:14px;height:14px;margin-top:-4px;" +
            "background:#000;border:1px solid #000;border-radius:50%}" +
            ".dcf-range::-moz-range-track{box-sizing:border-box;height:8px;border:1px solid #000;border-radius:0;background:#fff}" +
            ".dcf-range::-moz-range-progress{height:6px;background:#000}" +
            ".dcf-range::-moz-range-thumb{box-sizing:border-box;width:14px;height:14px;background:#000;border:1px solid #000;border-radius:50%}";
        (document.head || document.documentElement).appendChild(st);
    }

    async function openOverlay() {
        injectSliderStyle();
        if (document.getElementById("dcf-overlay")) return;
        const o = document.createElement("div");
        o.id = "dcf-overlay";
        o.style.cssText =
            "position:fixed;inset:0;z-index:1000000;background:#fff;color:#111;overflow:auto;" +
            "font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;font-size:14px";
        o.innerHTML = `
      <div style="position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e5e5e5;
        padding:12px 24px;display:flex;flex-wrap:wrap;gap:14px;align-items:center">
        <b style="font-size:20px;color:${BLUE}">Decathlon Sale</b>
        <button class="dcf-tab" data-view="all" style="padding:6px 12px;border:1px solid ${BLUE};cursor:pointer">All deals</button>
        <button class="dcf-tab" data-view="cart" style="padding:6px 12px;border:1px solid ${BLUE};cursor:pointer">Cart (<span id="dcf-cc">0</span>)</button>
        <label style="display:flex;align-items:center;gap:8px">
          Min discount
          <input id="dcf-range" type="range" min="0" max="90" value="${threshold}" class="dcf-range" style="width:140px">
          <input id="dcf-val" type="number" min="0" max="95" value="${threshold}"
            style="width:56px;padding:4px 6px;border:1px solid #bbb;border-radius:0">%
        </label>
        <label style="display:flex;align-items:center;gap:8px">
          Sort by
          <select id="dcf-sort" style="padding:4px 6px;border:1px solid #bbb;background:#fff">
            <option value="disc">Highest discount</option>
            <option value="plow">Price: low to high</option>
            <option value="phigh">Price: high to low</option>
          </select>
        </label>
        <label style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" id="dcf-hs" ${hideSold ? "checked" : ""}> Hide sold-out
        </label>
        <button id="dcf-dg" style="padding:6px 12px;border:1px solid #bbb;background:#fff;cursor:pointer">Diagnostics</button>
        <span id="dcf-status" style="color:#707070">Loading…</span>
        <button id="dcf-close" style="margin-left:auto;padding:8px 18px;border:1px solid #111;background:#fff;cursor:pointer">Close</button>
      </div>
      <div id="dcf-diag" style="display:none;margin:12px 24px;padding:12px;border:1px solid #ddd;background:#fafafa;font-size:13px"></div>
      <div id="dcf-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:24px 12px;padding:24px"></div>
      <div style="text-align:center;padding:0 0 40px"><button id="dcf-more" style="display:none;padding:12px 32px;border:1px solid #111;background:#fff;cursor:pointer">Show more</button></div>`;
        document.body.appendChild(o);
        document.body.style.overflow = "hidden";
        updatePanelVisibility();
        o.querySelector("#dcf-close").onclick = () => { o.remove(); document.body.style.overflow = ""; updatePanelVisibility(); };

        const status = o.querySelector("#dcf-status");
        const grid = o.querySelector("#dcf-grid");
        const more = o.querySelector("#dcf-more");
        const range = o.querySelector("#dcf-range");
        const paintRange = () => range.style.setProperty("--p", (Number(range.value) / 90 * 100) + "%");
        paintRange();
        const val = o.querySelector("#dcf-val");
        const sortSel = o.querySelector("#dcf-sort");
        const tabs = o.querySelectorAll(".dcf-tab");
        let products = new Map();
        let view = "all";
        let shown = 200;
        let statusBase = "";
        let soldHidden = new Set();
        const PAGE = 200;

        function setStatus(t) {
            if (t !== undefined) statusBase = t;
            if (status) {
                status.textContent =
                    statusBase + (view === "all" && hideSold && soldHidden.size ? ` · ${soldHidden.size} sold-out hidden` : "");
            }
        }

        const io = new IntersectionObserver(
            (entries) => entries.forEach((e) => {
                if (e.isIntersecting) {
                    io.unobserve(e.target);
                    try {
                        e.target._need && e.target._need();
                    } catch (err) {
                        LOG("IntersectionObserver target _need error", err);
                    }
                }
            }),
            { root: o, rootMargin: "400px" }
        );

        function updateCounts() {
            const cc = o.querySelector("#dcf-cc");
            if (cc) cc.textContent = Object.keys(cart || {}).length;
            if (tabs) {
                tabs.forEach((t) => {
                    const on = t.dataset.view === view;
                    t.style.background = on ? BLUE : "#fff";
                    t.style.color = on ? "#fff" : "#111";
                });
            }
        }

        function cardEl(p) {
            if (!p || typeof p !== "object" || !p.id) return null;
            let failed = false;
            let soldOut = !!p.soldOut;

            const a = document.createElement("a");
            a.href = p.href;
            a.target = "_blank";
            a.rel = "noopener";
            a.style.cssText = "text-decoration:none;color:#111;display:block";

            const w = document.createElement("div");
            w.style.cssText = "position:relative;aspect-ratio:1/1;background:#f4f4f4;overflow:hidden";
            const img = document.createElement("img");
            img.referrerPolicy = "no-referrer";
            img.decoding = "async";
            img.alt = p.name;
            img.style.cssText = "width:100%;height:100%;object-fit:contain;display:block";
            if (p.img) img.src = p.img;
            w.appendChild(img);

            const stock = document.createElement("div");
            stock.textContent = "Sold out";
            stock.style.cssText =
                "position:absolute;inset:0;background:rgba(255,255,255,.65);display:" + (soldOut ? "flex" : "none") +
                ";align-items:center;justify-content:center;font-weight:700;font-size:15px";
            w.appendChild(stock);

            const badge = document.createElement("span");
            badge.textContent = `-${p.disc}%`;
            badge.style.cssText =
                `position:absolute;left:8px;bottom:8px;background:${BLUE};color:#fff;font-weight:700;padding:3px 7px;font-size:12px`;
            w.appendChild(badge);

            const brand = document.createElement("div");
            brand.textContent = p.brand || "";
            brand.style.cssText = "margin-top:8px;font-size:11px;color:#707070;text-transform:uppercase;letter-spacing:.4px;min-height:13px";

            const name = document.createElement("div");
            name.textContent = p.name;
            name.style.cssText = "margin-top:2px;font-size:13px;line-height:1.35;max-height:2.7em;overflow:hidden";

            const price = document.createElement("div");
            price.style.cssText = "margin-top:4px;font-size:14px";
            const s = document.createElement("b");
            s.textContent = p.sale;
            const n = document.createElement("span");
            n.textContent = p.norm ? "MRP " + p.norm : "";
            n.style.cssText = "margin-left:8px;color:#707070;font-size:12px;text-decoration:line-through";
            price.append(s, n);

            const btn = document.createElement("button");
            btn.style.cssText = `margin-top:8px;width:100%;padding:8px;cursor:pointer;font-size:13px;border:1px solid ${BLUE}`;
            const pick = document.createElement("div");
            pick.style.cssText = "display:none;margin-top:6px;padding:8px;border:1px solid #ddd;background:#fafafa;font-size:12px";
            pick.onclick = (e) => { e.preventDefault(); e.stopPropagation(); };

            function paintBtn() {
                const c = cart && cart[p.id];
                btn.disabled = false;
                if (c) {
                    btn.textContent = `✓ In cart${c.size ? " · " + c.size : ""} (remove)`;
                    btn.style.background = BLUE; btn.style.color = "#fff";
                } else if (soldOut) {
                    btn.textContent = "Sold out";
                    btn.disabled = true;
                    btn.style.background = "#f4f4f4"; btn.style.color = "#999"; btn.style.borderColor = "#ddd";
                } else {
                    btn.textContent = "Add to cart";
                    btn.style.background = "#fff"; btn.style.color = BLUE;
                }
            }
            paintBtn();

            function addToCart(size, sizeObj) {
                const articleId = sizeObj && sizeObj.articleId ? Number(sizeObj.articleId) : null;
                const sellerId = (sizeObj && sizeObj.sellerId) || "Decathlon";
                cart[p.id] = { ...p, size, articleId, sellerId, added: Date.now() };
                saveLists();
                pick.style.display = "none";
                paintBtn();
                updateCounts();
                if (view === "cart") render();

                btn.textContent = "Adding to website cart…";
                syncWebsiteCart(p.id, cart[p.id], sizeObj).then((ok) => {
                    if (cart && cart[p.id]) {
                        btn.textContent = ok
                            ? `✓ Added to website cart${size ? " · " + size : ""}`
                            : `✓ In cart${size ? " · " + size : ""}`;
                        btn.style.background = BLUE;
                        btn.style.color = "#fff";
                    }
                }).catch((err) => {
                    LOG("Website cart addition error", err);
                });
            }

            function chip(label, fn, title) {
                const c = document.createElement("button");
                c.textContent = label;
                if (title) c.title = title;
                c.style.cssText = `margin:2px 4px 2px 0;padding:5px 10px;border:1px solid ${BLUE};background:#fff;cursor:pointer;font-size:12px;border-radius:3px`;
                c.onmouseenter = () => { c.style.background = BLUE; c.style.color = "#fff"; };
                c.onmouseleave = () => { c.style.background = "#fff"; c.style.color = "#111"; };
                c.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fn(); };
                return c;
            }

            function showPicker(info) {
                pick.textContent = "";
                const msg = (t) => {
                    const d = document.createElement("div");
                    d.textContent = t;
                    d.style.marginBottom = "6px";
                    pick.appendChild(d);
                };
                if (!info || !info.ok) {
                    msg("Couldn't read product sizes. You can still add to cart:");
                    pick.appendChild(chip("Add to cart", () => addToCart("", { articleId: info && info.defaultArticleId, sellerId: info && info.sellerId })));
                    return;
                }
                const sizes = Array.isArray(info.sizes) ? info.sizes : [];
                if (!sizes.length) {
                    msg("No specific sizes listed (one-size product):");
                    pick.appendChild(chip("Add to cart", () => addToCart("One Size", { articleId: info.defaultArticleId, sellerId: info.sellerId })));
                } else {
                    const avail = sizes.filter((x) => x && x.available);
                    if (!avail.length) {
                        msg("Sold out in all sizes.");
                        return;
                    }
                    msg("Select size (in stock):");
                    avail.forEach((x) => {
                        pick.appendChild(chip(x.label, () => addToCart(x.label, x), x.title));
                    });
                }
            }

            btn.onclick = (e) => {
                e.preventDefault(); e.stopPropagation();
                if (cart && cart[p.id]) {
                    toggleIn(cart, p);
                    paintBtn();
                    updateCounts();
                    if (view === "cart") render();
                    return;
                }
                if (pick.style.display === "block") { pick.style.display = "none"; return; }
                pick.style.display = "block";
                pick.textContent = "Loading sizes…";
                getInfo(p.href, showPicker, true);
            };

            // lazy image + stock check when the card scrolls into view
            const need = () => {
                if (!(hideSold || !p.img || failed)) return;
                getInfo(p.href, (info) => {
                    if (!info) return;
                    if (info.img && (!img.getAttribute("src") || failed)) img.src = info.img;
                    if (info.soldOut === true) {
                        soldOut = true;
                        stock.style.display = "flex";
                        paintBtn();
                        if (view === "all" && hideSold) {
                            a.style.display = "none";
                            soldHidden.add(p.id);
                            setStatus();
                        }
                    }
                });
            };
            img.onerror = () => { if (!failed) { failed = true; need(); } };
            img.onload = () => {
                // a tiny image is a badge or placeholder, not a product photo
                if (!failed && (img.naturalWidth < 120 || img.naturalHeight < 120)) { failed = true; need(); }
            };
            w._need = need;
            io.observe(w);

            a.append(w, brand, name, price, btn, pick);
            return a;
        }

        function render() {
            soldHidden = new Set();
            let list = [];
            let hiddenSold = 0;
            if (view === "cart") list = Object.values(cart || {}).filter((p) => p && typeof p === "object");
            else {
                const all = products && typeof products.values === "function" ? [...products.values()].filter((p) => p && typeof p === "object") : [];
                list = all.filter((p) => ((p && p.disc) || 0) >= threshold);
                if (hideSold) {
                    hiddenSold = list.filter((p) => p && p.soldOut).length;
                    list = list.filter((p) => p && !p.soldOut);
                }
            }
            const mode = sortSel ? sortSel.value : "disc";
            if (mode === "disc") list.sort((a, b) => ((b && b.disc) || 0) - ((a && a.disc) || 0) || ((a && a.saleN) || 0) - ((b && b.saleN) || 0));
            else if (mode === "plow") list.sort((a, b) => ((a && a.saleN) || 0) - ((b && b.saleN) || 0));
            else list.sort((a, b) => ((b && b.saleN) || 0) - ((a && a.saleN) || 0));

            if (grid) {
                grid.textContent = "";
                list.slice(0, shown).forEach((p) => {
                    try {
                        const el = cardEl(p);
                        if (el) grid.appendChild(el);
                    } catch (err) {
                        LOG("cardEl error", p && p.id, err);
                    }
                });
            }
            if (more) more.style.display = list.length > shown ? "inline-block" : "none";

            if (view === "all") {
                const totalScanned = products && products.size ? products.size : list.length;
                setStatus(
                    `${list.length} items at ${threshold}% off or more (of ${totalScanned} scanned)` +
                    (hiddenSold ? ` · ${hiddenSold} sold-out hidden` : "")
                );
                if (grid && !list.length && totalScanned) grid.textContent = "Nothing at this discount. Lower the slider.";
            } else {
                const total = list.reduce((t, p) => t + ((p && p.saleN) || 0), 0);
                const label = "in cart";
                setStatus(
                    `${list.length} items ${label}` +
                    (view === "cart" && list.length ? ` · total ₹${Math.round(total).toLocaleString("en-IN")}` : "")
                );
                if (grid && !list.length) grid.textContent = `Nothing ${label} yet.`;
            }
            updateCounts();
        }

        // ---------- diagnostics ----------
        async function checkProduct(txt, out) {
            const id = (txt.match(PID_RE) || txt.match(/^(\d{6,})$/) || [])[1];
            if (!id) { out.textContent = "Couldn't find a product number in that."; return; }
            const p = products.get(id);
            const L = [];
            if (p) {
                L.push(`Found (via ${p.src.replace(location.origin, "")})`);
                L.push(`Read as: ${p.brand ? p.brand + " · " : ""}${p.name} | ${p.sale} (MRP ${p.norm || "?"}) | discount ${p.disc}%${p.soldOut ? " | SOLD OUT" : ""}`);
                L.push(p.disc >= threshold
                    ? (p.soldOut && hideSold ? "Hidden by the sold-out filter." : "It passes your filters.")
                    : `Hidden: its discount (${p.disc}%) is below your ${threshold}% filter.`);
            } else {
                L.push("Not found in any scanned collection. Open the sale page it appears on and use the 'Scroll this page' button, or paste that page's link below.");
            }
            const href = p ? p.href : /^https?:/.test(txt) ? txt : (location.origin + "/p/" + id);
            out.textContent = L.join("\n") + "\nChecking sizes…";
            getInfo(href, (info) => {
                L.push(!info.ok
                    ? "Couldn't open the product page."
                    : info.sizes.length
                        ? `Sizes in stock: ${info.sizes.filter((x) => x.available).map((x) => x.label + (x.title ? ` (${x.title})` : "")).join(", ") || "none (sold out)"}`
                        : "Couldn't read sizes from the page.");
                out.textContent = L.join("\n");
            }, true);
        }

        function renderDiag() {
            const d = o.querySelector("#dcf-diag");
            const all = [...products.values()];
            const cnt = (f) => all.filter(f).length;
            const rows = scanLog
                .slice()
                .sort((x, y) => y.found - x.found)
                .map((r) =>
                    `<div>${r.found}${r.expected ? "/" + r.expected : ""} items · ${r.pages} request(s)${r.mode ? " · " + esc(r.mode) : ""} · ${esc(r.url.replace(location.origin, ""))}${r.note ? " · " + esc(r.note) : ""}</div>`)
                .join("");
            d.innerHTML = `
        <b>Scan report</b>
        <div style="margin:6px 0">Collections scanned: ${scanLog.length} · products found: ${all.length}</div>
        <div>Discount ≥ ${threshold}%: ${cnt((p) => p.disc >= threshold)} · 40–${threshold - 1}%: ${cnt((p) => p.disc >= 40 && p.disc < threshold)} · under 40%: ${cnt((p) => p.disc > 0 && p.disc < 40)} · no discount: ${cnt((p) => !p.disc)} · sold out: ${cnt((p) => p.soldOut)}</div>
        <div style="max-height:160px;overflow:auto;margin:8px 0;background:#fff;border:1px solid #eee;padding:6px">${rows || "No collections scanned yet."}</div>
        <div style="margin-bottom:8px"><button id="dcf-scroll" style="padding:5px 12px;cursor:pointer">Scroll this page to load everything</button>
          <span style="color:#707070"> (use this while on a sale page, then reopen if the page changes)</span></div>
        <div id="dcf-scroll-out" style="margin-bottom:8px"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">
          <input id="dcf-chk" placeholder="Paste a product link to check why it is missing" style="flex:1;min-width:240px;padding:5px;border:1px solid #bbb">
          <button id="dcf-chk-go" style="padding:5px 12px;cursor:pointer">Check</button>
        </div>
        <div id="dcf-chk-out" style="margin-bottom:8px;white-space:pre-wrap"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input id="dcf-extra" placeholder="Paste a sale or collection page link to scan it too" style="flex:1;min-width:240px;padding:5px;border:1px solid #bbb">
          <button id="dcf-extra-go" style="padding:5px 12px;cursor:pointer">Scan this URL</button>
        </div>
        <div id="dcf-extra-out" style="margin-top:6px"></div>`;
            d.querySelector("#dcf-chk-go").onclick = () =>
                checkProduct(d.querySelector("#dcf-chk").value.trim(), d.querySelector("#dcf-chk-out"));
            d.querySelector("#dcf-scroll").onclick = async () => {
                const out = d.querySelector("#dcf-scroll-out");
                if (!productsFrom(document).length) {
                    out.textContent = "No products on this page. Open a sale or collection page first.";
                    return;
                }
                const before = products.size;
                await liveHarvest(products, (n, msg) => { if (msg) out.textContent = msg; });
                render();
                renderDiag();
                d.querySelector("#dcf-scroll-out").textContent = `Added ${products.size - before} new products.`;
            };
            d.querySelector("#dcf-extra-go").onclick = async () => {
                const v = d.querySelector("#dcf-extra").value.trim();
                const out = d.querySelector("#dcf-extra-out");
                let u;
                try { u = new URL(v); } catch { out.textContent = "Paste a full link starting with https://"; return; }
                if (u.origin !== location.origin || !/^\/c\//.test(u.pathname)) {
                    out.textContent = "Use a Decathlon collection page address (it contains /c/).";
                    return;
                }
                u.search = ""; u.hash = "";
                out.textContent = "Scanning…";
                const before = products.size;
                await crawlListing(u.href, "added by you", products, (n) => { out.textContent = `Scanning… ${n} products so far`; });
                if (!extraUrls.includes(u.href)) {
                    extraUrls.push(u.href);
                    try {
                        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
                            chrome.storage.local.set({ dc_extra: extraUrls }, () => {
                                if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                                    /* ignore */
                                }
                            });
                        }
                    } catch (e) {
                        LOG("Storage save extra error", e);
                    }
                }
                render();
                renderDiag();
                d.querySelector("#dcf-extra-out").textContent =
                    `Added ${products.size - before} new products. This link will be scanned every time from now on.`;
            };
        }

        function setThreshold(v) {
            try {
                v = Math.max(0, Math.min(95, parseInt(v, 10) || 0));
                threshold = v;
                if (range) { range.value = v; paintRange(); }
                if (val) val.value = v;
                const pv = document.getElementById("dcf-pval");
                if (pv) pv.value = v;
                save();
                shown = PAGE;
                render();
            } catch (e) {
                LOG("setThreshold error", e);
            }
        }
        range.oninput = (e) => setThreshold(e.target.value);
        val.oninput = (e) => setThreshold(e.target.value);
        sortSel.onchange = () => { shown = PAGE; render(); };
        more.onclick = () => { shown += PAGE; render(); };
        tabs.forEach((t) => (t.onclick = () => { view = t.dataset.view; shown = PAGE; render(); }));
        o.querySelector("#dcf-hs").onchange = (e) => { hideSold = e.target.checked; save(); shown = PAGE; render(); };
        o.querySelector("#dcf-dg").onclick = () => {
            const d = o.querySelector("#dcf-diag");
            if (d.style.display === "none") { renderDiag(); d.style.display = "block"; }
            else d.style.display = "none";
        };
        updateCounts();

        try {
            products = await crawlAll((n, msg) => {
                if (view === "all") setStatus(msg || `Scanning sale collections… ${n} products so far`);
            });
            render();
            if (!products.size) setStatus("No sale products found. Open Diagnostics and paste a sale page link.");
        } catch (e) {
            setStatus("Failed, check console (F12) for [DCF] logs");
            LOG(e);
        }
    }

    // ---------- small panel (draggable, minimizable & auto-hidden in checkout) ----------
    let panelPos = null;
    let panelMinimized = false;

    function isCartDrawerOrModalOpen() {
        return !!(
            /(\/cart|checkout|basket|\/bag)/i.test(location.pathname) ||
            document.querySelector(
                'aside[class*="cart" i], [class*="mini-cart" i], [class*="minicart" i], [class*="cart-drawer" i]'
            )
        );
    }

    function updatePanelVisibility() {
        const p = document.getElementById("dcf-panel");
        if (!p) return;
        const overlayOpen = !!document.getElementById("dcf-overlay");
        const inCartOrCheckout = isCartDrawerOrModalOpen();
        if (overlayOpen || inCartOrCheckout || p.dataset.userClosed) {
            p.style.display = "none";
        } else {
            p.style.display = panelMinimized ? "flex" : "block";
        }
    }

    function buildPanel() {
        if (document.getElementById("dcf-panel")) return;
        const p = document.createElement("div");
        p.id = "dcf-panel";
        p.style.cssText =
            "position:fixed;bottom:84px;right:16px;z-index:999999;background:#111;color:#fff;" +
            "padding:10px 12px;border-radius:10px;font:13px sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.35);" +
            "max-width:220px;user-select:none;transition:box-shadow .2s;";

        if (panelPos && panelPos.top !== undefined && panelPos.left !== undefined) {
            p.style.top = panelPos.top;
            p.style.left = panelPos.left;
            p.style.bottom = "auto";
            p.style.right = "auto";
        }

        const renderPanelContent = () => {
            if (panelMinimized) {
                p.style.padding = "6px 12px";
                p.style.cursor = "pointer";
                p.innerHTML = `
                    <div style="display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px">
                        <span>🏷️ Deals (${threshold}%)</span>
                        <span style="font-size:10px;opacity:.7">▲</span>
                    </div>`;
                p.onclick = () => {
                    if (p.dataset.wasDragging) return;
                    panelMinimized = false;
                    safeStorageSet({ dc_panel_min: false });
                    p.style.padding = "10px 12px";
                    p.style.cursor = "default";
                    renderPanelContent();
                };
            } else {
                p.onclick = null;
                p.innerHTML = `
                    <div id="dcf-drag-handle" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;cursor:grab;color:#aaa;font-size:11px;font-weight:700;letter-spacing:1px">
                        <span style="display:flex;align-items:center;gap:4px">⋮⋮ DECATHLON DEALS</span>
                        <div style="display:flex;gap:6px;align-items:center">
                            <button id="dcf-pmin" style="background:none;border:none;color:#fff;cursor:pointer;font-size:14px;line-height:1;padding:0 2px" title="Minimize">−</button>
                            <button id="dcf-pclose" style="background:none;border:none;color:#888;cursor:pointer;font-size:12px;line-height:1;padding:0 2px" title="Close">✕</button>
                        </div>
                    </div>
                    <label style="display:flex;gap:6px;align-items:center">
                        <input type="checkbox" id="dcf-on" ${enabled ? "checked" : ""}>
                        Min discount
                        <input type="number" id="dcf-pval" min="0" max="95" value="${threshold}" style="width:48px;padding:2px;border:1px solid #444;background:#222;color:#fff">%
                    </label>
                    <button id="dcf-all" style="margin-top:8px;width:100%;padding:6px;cursor:pointer;background:#fff;color:#111;border:0;font-weight:600;font-size:12px;border-radius:4px">Show ALL deals (one page)</button>`;

                p.querySelector("#dcf-on").onchange = (e) => { enabled = e.target.checked; save(); apply(); };
                p.querySelector("#dcf-pval").oninput = (e) => { threshold = parseInt(e.target.value, 10) || 0; save(); apply(); };
                p.querySelector("#dcf-all").onclick = openOverlay;
                p.querySelector("#dcf-pmin").onclick = (e) => {
                    e.stopPropagation();
                    panelMinimized = true;
                    safeStorageSet({ dc_panel_min: true });
                    renderPanelContent();
                };
                p.querySelector("#dcf-pclose").onclick = (e) => {
                    e.stopPropagation();
                    p.style.display = "none";
                    p.dataset.userClosed = "true";
                };
            }
            initDrag();
        };

        function initDrag() {
            const handle = p.querySelector("#dcf-drag-handle") || p;
            let startX = 0, startY = 0, initialLeft = 0, initialTop = 0, isDragging = false;

            const onMouseMove = (e) => {
                const dx = e.clientX - startX;
                const dy = e.clientY - startY;
                if (!isDragging && Math.hypot(dx, dy) > 4) {
                    isDragging = true;
                    p.dataset.wasDragging = "true";
                }
                if (isDragging) {
                    const newLeft = Math.max(10, Math.min(window.innerWidth - p.offsetWidth - 10, initialLeft + dx));
                    const newTop = Math.max(10, Math.min(window.innerHeight - p.offsetHeight - 10, initialTop + dy));
                    p.style.left = `${newLeft}px`;
                    p.style.top = `${newTop}px`;
                    p.style.right = "auto";
                    p.style.bottom = "auto";
                }
            };

            const onMouseUp = () => {
                window.removeEventListener("mousemove", onMouseMove);
                window.removeEventListener("mouseup", onMouseUp);
                if (isDragging) {
                    panelPos = { left: p.style.left, top: p.style.top };
                    safeStorageSet({ dc_panel_pos: panelPos });
                    setTimeout(() => { delete p.dataset.wasDragging; }, 50);
                }
            };

            handle.onmousedown = (e) => {
                if (e.target.tagName === "INPUT" || e.target.tagName === "BUTTON") return;
                startX = e.clientX;
                startY = e.clientY;
                const rect = p.getBoundingClientRect();
                initialLeft = rect.left;
                initialTop = rect.top;
                isDragging = false;
                delete p.dataset.wasDragging;
                window.addEventListener("mousemove", onMouseMove);
                window.addEventListener("mouseup", onMouseUp);
            };
        }

        renderPanelContent();
        document.body.appendChild(p);
        updatePanelVisibility();
    }

    const save = () => {
        try {
            if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
                chrome.storage.local.set({ dc_threshold: threshold, dc_enabled: enabled, dc_hidesold: hideSold }, () => {
                    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) {
                        /* ignore */
                    }
                });
            }
        } catch (e) {
            LOG("Storage save error", e);
        }
    };

    try {
        if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) {
            chrome.storage.local.get(
                ["dc_threshold", "dc_enabled", "dc_hidesold", "dc_cart", "dc_extra", "dc_panel_pos", "dc_panel_min"],
                (r) => {
                    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.lastError) return;
                    if (!r) return;
                    if (r.dc_threshold !== undefined) threshold = r.dc_threshold;
                    if (r.dc_enabled !== undefined) enabled = r.dc_enabled;
                    if (r.dc_hidesold !== undefined) hideSold = r.dc_hidesold;
                    if (r.dc_panel_pos) panelPos = r.dc_panel_pos;
                    if (r.dc_panel_min !== undefined) panelMinimized = r.dc_panel_min;
                    cart = r.dc_cart || {};
                    extraUrls = r.dc_extra || [];
                    buildPanel();
                    apply();
                    window.addEventListener("popstate", updatePanelVisibility);
                    if (location.pathname.replace(/\/+$/, "") === "") openOverlay();
                    let t;
                    if (document.body) {
                        new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { apply(); updatePanelVisibility(); }, 400); })
                            .observe(document.body, { childList: true, subtree: true });
                    }
                }
            );
        }
    } catch (e) {
        LOG("Storage init error", e);
    }
})();