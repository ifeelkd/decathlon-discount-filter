# Decathlon Discount Filter: Install, Update and Use

A Chrome extension for Decathlon India (decathlon.in). It gathers sale items at or above a chosen discount (default 65%) into one page, with wishlist, cart, size selection and a sold-out filter.

Works on desktop Chrome, Edge and Brave. It does not work in the mobile Chrome app. It can be installed next to the H&M and Zara extensions, since each lives in its own folder.

---

## 1. Folder setup

1. Create a folder named `decathlon-discount-filter`.
2. Put these two files inside it:
   - `manifest.json`
   - `content.js`
3. Optional: keep this file in the same folder. Chrome ignores it.

---

## 2. First-time install

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `decathlon-discount-filter` folder.
4. Make sure "Decathlon Discount Filter" is switched on.
5. Open `www.decathlon.in`.

---

## 3. Updating

1. Replace the contents of `manifest.json` and `content.js` with the new code.
2. Go to `chrome://extensions` and click the circular **reload** icon on the extension.
3. Refresh the Decathlon tab.

Your settings, wishlist and cart are kept across updates.

---

## 4. Using the extension

### Opening the one-page deals view
- On the Decathlon home page, the overlay opens automatically.
- On any other Decathlon page, click **Show ALL deals (one page)** in the small black panel at the bottom-right.
- The extension finds Decathlon's sale collections (for example "Decathlon Sale 2026") and loads every product it can reach. It shows both the price and the MRP.

### How all items get loaded
Decathlon shows only about 20 items at first and loads more as you scroll. The extension handles this in two steps:
1. It tries several ways of asking the site for the next batch, and remembers the one that works.
2. If that does not load everything and you are standing on a sale page, it scrolls that page for you and collects what appears. You can also start this yourself from **Diagnostics** with **Scroll this page to load everything**.

For the most complete results, open the main sale page (`/c/last-chance-lowest-prices-618810`) and then click **Show ALL deals**.

### Changing the discount %
- Use the slider or the number box in the top bar. The grid updates instantly and the value is saved.
- Discounts come from the "% off" label, or from price and MRP when there is no label.

### Sorting
- Use the **Sort by** dropdown: highest discount, price low to high, or price high to low.
- 200 items are shown at a time. Click **Show more** for the next batch.

### Hide sold-out items
- The **Hide sold-out** checkbox is on by default. Items marked out of stock on the listing are hidden at once.
- As cards scroll into view, the extension also checks each product page in the background, so a sold-out item can disappear a moment later.
- Wishlist and Cart views never hide items. Sold-out ones are marked "Sold out".

### Wishlist (heart button)
- Click the heart on a product image to add or remove it. The label "In wishlist" shows when it is saved.
- Click **Wishlist** in the top bar to see only saved items.
- **Website Sync**: Items are saved inside the extension and also automatically synced to your Decathlon website wishlist and account whenever you are logged into Decathlon. (If not logged in, they remain safely saved in the extension).

### Cart and size selection
- Click **Add to cart**. A size picker opens showing all sizes currently in stock.
- Sizes and real-time inventory are fetched directly via Decathlon's product & stock APIs (with fallback to page scripts), so available sizes load instantly.
- Pick a size. The button reads "Adding to website cart…" and connects directly to Decathlon's official cart service (`/services/be/cart/v10/cart`).
- When confirmed, the button reads "✓ Added to website cart · M" and updates Decathlon's cart session and header counter.
- The item is now inside your real Decathlon cart (`decathlon.in/cart`), ready for checkout!

### Wishlist and cart storage
- Cart items are synced straight to Decathlon's official website cart AND tracked inside the extension for reviewing total discounts.
- Wishlist items are saved in the extension AND synced with Decathlon's official website wishlist whenever logged in.

### Diagnostics
Click **Diagnostics** to see:
- Every collection scanned, how many items were loaded out of how many the page claims, and which loading method worked.
- A discount breakdown.
- **Check a product**: paste a product link to see whether it was found, its discount, and its sizes.
- **Scan this URL**: paste another sale or collection page link (it contains `/c/`). It is scanned now and remembered for future scans.
- **Scroll this page to load everything**: for when you are on a sale page and the count is short.

### Normal Decathlon pages
- On regular collection pages, products below your discount are hidden automatically. Use the checkbox in the small panel to turn this off.

---

## 5. Troubleshooting

| Problem | What to try |
|---|---|
| Only about 20 items load per collection | Open a sale page, then use Diagnostics and **Scroll this page to load everything**. |
| 0 items | Open Diagnostics and check whether a collection was scanned. Paste a sale page link into "Scan this URL". |
| Some items missing | Items below your discount are hidden on purpose. Lower the slider, or use "Check a product". |
| Size picker can't read sizes | Sizes are loaded from Decathlon's live inventory API. If an item has no sizes (e.g., equipment or one-size gear), click "Add without size" or "One Size". |
| It stopped working after a Decathlon update | Press F12 and look at the Console for lines starting with `[DCF]`. |
| Wishlist or cart looks empty | They are per browser profile. Check you are on the same Chrome profile. |

---

## 6. Removing the extension

Go to `chrome://extensions`, find the extension and click **Remove**. This also clears the saved settings, wishlist and cart.
