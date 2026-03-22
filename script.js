// script.js
let currentStep = 1;
let userInput = {};
let selectedOccasion = "";
let selectedHobbies = [];
let currentGifts = [];
let currentGiftsAll = [];
let visibleGiftsCount = 0;
const GIFTS_PAGE_SIZE = 9;
let savedProfiles = JSON.parse(localStorage.getItem("giftProfiles")) || [];
let toastTimer = null;
let dialogResolve = null;
let allGifts = [];
let productsLoaded = false;

const PRODUCTS_CACHE_KEY = "giftyProductsCacheV1";
const PRODUCTS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const APPROX_USD_TO_INR = 85;
const MIN_RELATED_PRODUCTS = 50;
const API_PAGE_LIMIT = 100;
const TRENDS_CACHE_KEY = "giftyTrendsV1";
const TRENDS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const TRENDS_MIN_ITEMS = 50;
const DEFAULT_TRENDS_INTERESTS = ["Tech", "Books", "Foodie", "Travel", "Fitness", "Music", "Gardening", "Cooking"];
const DEFAULT_TRENDS_BUDGET = 25000;
const INTEREST_STOPWORDS = new Set([
    "gift", "gifts", "set", "combo", "pack", "with", "for", "and", "the", "a", "an",
    "new", "best", "premium", "special", "smart", "mini", "pro", "plus"
]);

function buildShopLink(query) {
    const q = encodeURIComponent(query || "");
    return `https://www.amazon.in/s?k=${q}`;
}

function normalizeText(text) {
    return (text || "").toString().toLowerCase();
}

function tokenize(text) {
    return normalizeText(text)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 40);
}

function uniq(arr) {
    return Array.from(new Set(arr.filter(Boolean)));
}

function mapApiProductToGift(p) {
    const title = p.title || p.name || "Gift idea";
    const description = p.description || "";
    const category = (p.category || "").toString();

    const tags = new Set([
        ...tokenize(title),
        ...tokenize(description),
        ...tokenize(category.replace(/[-_]/g, " "))
    ]);

    const priceInr = Math.round((Number(p.price) || 0) * APPROX_USD_TO_INR);

    const eco = ["groceries", "skincare"].includes(category);
    const fastDelivery = !["furniture"].includes(category);

    return {
        id: `d-${p.id}`,
        name: title,
        price: priceInr > 0 ? priceInr : 999,
        image: p.thumbnail || (Array.isArray(p.images) ? p.images[0] : ""),
        categories: [category],
        tags: Array.from(tags),
        eco,
        fastDelivery,
        description: description || "A great gift choice for the right person.",
        link: buildShopLink(title)
    };
}

function mapPlatziProductToGift(p) {
    const title = p.title || "Gift idea";
    const description = p.description || "";
    const categoryName = p.category && p.category.name ? p.category.name : "";
    const category = normalizeText(categoryName);

    const tags = new Set([
        ...tokenize(title),
        ...tokenize(description),
        ...tokenize(categoryName)
    ]);

    const images = Array.isArray(p.images) ? p.images : [];
    const image = images.find(Boolean) || "";

    const priceInr = Math.round((Number(p.price) || 0) * APPROX_USD_TO_INR);
    const eco = ["groceries"].includes(category);
    const fastDelivery = !["furniture"].includes(category);

    return {
        id: `p-${p.id}`,
        name: title,
        price: priceInr > 0 ? priceInr : 999,
        image,
        categories: [category],
        tags: Array.from(tags),
        eco,
        fastDelivery,
        description: description || "A great gift choice for the right person.",
        link: buildShopLink(title)
    };
}

function cacheKeyForCategories(categories) {
    const c = (categories || []).map(normalizeText).sort().join(",");
    return c ? `${PRODUCTS_CACHE_KEY}:cats:${c}` : PRODUCTS_CACHE_KEY;
}

function readProductsCache(cacheKey) {
    try {
        const raw = localStorage.getItem(cacheKey);
        if (!raw) return null;
        const cached = JSON.parse(raw);
        if (!cached || !Array.isArray(cached.items) || typeof cached.ts !== "number") return null;
        if (Date.now() - cached.ts > PRODUCTS_CACHE_TTL_MS) return null;
        return cached.items;
    } catch {
        return null;
    }
}

function writeProductsCache(cacheKey, items) {
    try {
        localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), items }));
    } catch {}
}

function readCache(key, ttlMs) {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return null;
        const cached = JSON.parse(raw);
        if (!cached || typeof cached.ts !== "number") return null;
        if (Date.now() - cached.ts > ttlMs) return null;
        return cached.items ?? null;
    } catch {
        return null;
    }
}

function writeCache(key, items) {
    try {
        localStorage.setItem(key, JSON.stringify({ ts: Date.now(), items }));
    } catch {}
}

async function loadProductsForCategories(categories) {
    const uniqueCategories = uniq((categories || []).map(normalizeText));
    const cacheKey = cacheKeyForCategories(uniqueCategories);

    const cached = readProductsCache(cacheKey);
    if (cached) return cached;

    // Prefer the full no-key product pool and filter client-side.
    // This reliably yields enough interest-related products across different public APIs.
    await loadProducts();
    if (uniqueCategories.length === 0) return allGifts;

    try {
        const filtered = allGifts.filter(g => {
            const cats = (g.categories || []).map(normalizeText);
            return uniqueCategories.some(c => cats.includes(c));
        });

        const pool = filtered.length >= 10 ? filtered : allGifts;
        writeProductsCache(cacheKey, pool);
        return pool;
    } catch (e) {
        console.warn(e);
        return allGifts;
    }
}

async function loadProducts() {
    if (productsLoaded) return;

    const cached = readProductsCache(PRODUCTS_CACHE_KEY);
    if (cached) {
        allGifts = cached;
        productsLoaded = true;
        return;
    }

    showToast("Loading products…", "info", 1200);

    try {
        const loadDummyJson = async () => {
            const products = [];
            let skip = 0;
            let total = 0;

            while (products.length < API_PAGE_LIMIT * 2) {
                const url = `https://dummyjson.com/products?limit=${API_PAGE_LIMIT}&skip=${skip}`;
                const res = await fetch(url);
                if (!res.ok) throw new Error(`DummyJSON request failed: ${res.status}`);
                const data = await res.json();

                const page = Array.isArray(data.products) ? data.products : [];
                total = Number(data.total) || total;
                products.push(...page);

                if (page.length === 0) break;
                skip += page.length;
                if (total && skip >= total) break;
                if (page.length < API_PAGE_LIMIT) break;
            }

            return products.map(mapApiProductToGift).filter(g => g.id && g.name);
        };

        const loadPlatzi = async () => {
            // Public no-key API: https://api.escuelajs.co/api/v1/products
            const out = [];
            let offset = 0;

            while (out.length < 300) {
                const url = `https://api.escuelajs.co/api/v1/products?offset=${offset}&limit=100`;
                const res = await fetch(url);
                if (!res.ok) throw new Error(`Platzi request failed: ${res.status}`);
                const page = await res.json();
                if (!Array.isArray(page) || page.length === 0) break;
                out.push(...page);
                offset += page.length;
                if (page.length < 100) break;
            }

            return out.map(mapPlatziProductToGift).filter(g => g.id && g.name);
        };

        const [dummyItems, platziItems] = await Promise.all([
            loadDummyJson().catch(e => (console.warn(e), [])),
            loadPlatzi().catch(e => (console.warn(e), []))
        ]);

        const merged = [...dummyItems, ...platziItems];
        if (merged.length < 30) throw new Error("Not enough products returned.");

        allGifts = Array.from(new Map(merged.map(i => [i.id, i])).values());
        productsLoaded = true;

        writeProductsCache(PRODUCTS_CACHE_KEY, allGifts);
    } catch (e) {
        // Fallback (minimal) to keep UI usable offline
        allGifts = [
            {
                id: "local-9001",
                name: "Gift Card (Flexible Choice)",
                price: 1000,
                image: "https://picsum.photos/id/1060/600/400",
                categories: ["gift"],
                tags: ["gift", "card", "flexible"],
                eco: false,
                fastDelivery: true,
                description: "Perfect when you’re unsure — let them choose what they love.",
                link: buildShopLink("gift card")
            },
            {
                id: "local-9002",
                name: "Scented Candle Set",
                price: 1299,
                image: "https://picsum.photos/id/1069/600/400",
                categories: ["home"],
                tags: ["candle", "home", "relax", "fragrance"],
                eco: false,
                fastDelivery: true,
                description: "A safe, premium-feel gift for most occasions.",
                link: buildShopLink("scented candle set")
            }
        ];
        productsLoaded = true;
        showToast("Using offline product list (network unavailable).", "warning", 2600);
        console.warn(e);
    }
}

function occasionKeywords(occasion) {
    const map = {
        birthday: ["gift", "fragrance", "watch", "sunglasses", "skincare", "headphones", "laptop", "phone"],
        anniversary: ["fragrance", "jewellery", "watch", "home", "decor", "skincare", "bags"],
        diwali: ["decor", "lighting", "home", "gift", "fragrance", "sweets", "groceries"],
        "raksha-bandhan": ["watch", "bags", "fragrance", "gift", "sweets"],
        wedding: ["home", "decor", "kitchen", "lighting", "gift"],
        "baby-shower": ["skincare", "gift", "home"],
        farewell: ["watch", "sunglasses", "fragrance", "gift", "laptop", "bags"]
    };
    return map[occasion] || ["gift"];
}

function interestKeywords(interests) {
    const mapping = {
        tech: ["smartphone", "laptop", "headphones", "earbuds", "wireless", "smartwatch", "tablet", "gaming"],
        books: ["book", "novel", "reading", "journal", "notebook", "kindle", "stationery"],
        foodie: ["chocolate", "snack", "coffee", "tea", "gourmet", "spice", "groceries"],
        travel: ["travel", "backpack", "luggage", "suitcase", "passport", "neck", "pillow", "sunglasses"],
        fitness: ["fitness", "yoga", "dumbbell", "resistance", "protein", "sports", "running", "watch"],
        music: ["headphones", "earbuds", "speaker", "wireless", "audio"],
        gardening: ["planter", "seeds", "soil", "garden", "watering"],
        cooking: ["kitchen", "cookware", "knife", "pan", "bake", "spice", "groceries"]
    };

    const out = [];
    (interests || []).forEach(i => {
        const key = normalizeText(i);
        Object.keys(mapping).forEach(k => {
            if (key.includes(k)) out.push(...mapping[k]);
        });
        out.push(...tokenize(i).filter(t => t.length >= 4 && !INTEREST_STOPWORDS.has(t)));
    });
    return Array.from(new Set(out)).slice(0, 30);
}

function interestCategoryHints(interests) {
    const map = {
        tech: ["electronics", "smartphones", "laptops"],
        foodie: ["groceries"],
        travel: ["womens-bags", "sunglasses", "shoes"],
        fitness: ["mens-shoes", "womens-shoes", "mens-watches", "womens-watches"],
        music: ["electronics", "smartphones", "laptops"],
        gardening: ["home-decoration", "lighting"],
        cooking: ["groceries"]
    };

    const out = [];
    (interests || []).forEach(i => {
        const key = normalizeText(i);
        Object.keys(map).forEach(k => {
            if (key.includes(k)) out.push(...map[k]);
        });
    });
    return uniq(out);
}

function giftMatchesInterests(gift, interests) {
    if (!interests || interests.length === 0) return true;

    const keywords = interestKeywords(interests);
    const categoryHints = interestCategoryHints(interests);

    const hay = `${gift.name} ${gift.description} ${(gift.categories || []).join(" ")} ${(gift.tags || []).join(" ")}`.toLowerCase();
    const cats = (gift.categories || []).map(c => normalizeText(c));

    // Strict mode: category match preferred when available
    const categoryHit = categoryHints.length > 0 && categoryHints.some(h => cats.includes(normalizeText(h)));
    if (categoryHit) return true;

    // Otherwise require a meaningful keyword hit (ignore generic words)
    const keywordHit = keywords.some(k => k && k.length >= 4 && !INTEREST_STOPWORDS.has(k) && hay.includes(k));
    return keywordHit;
}

function curatedIdeaPhrases(interests) {
    const ideas = [];
    const add = (arr) => ideas.push(...arr);

    (interests || []).forEach(i => {
        const key = normalizeText(i);

        if (key.includes("tech")) add([
            "Tech accessory kit",
            "Wireless charger",
            "Bluetooth speaker",
            "USB-C hub",
            "Smart desk lamp",
            "Laptop stand"
        ]);

        if (key.includes("books")) add([
            "Bestselling book bundle",
            "Hardcover novel",
            "Reading light",
            "Bookmark set",
            "Journal + pen set",
            "Book lover tote bag"
        ]);

        if (key.includes("food")) add([
            "Gourmet snack box",
            "Artisan chocolate set",
            "Coffee sampler pack",
            "Tea gift set",
            "Spice gift box",
            "Kitchen essentials kit"
        ]);

        if (key.includes("travel")) add([
            "Travel organizer pouch",
            "Compact toiletry kit",
            "Neck pillow + eye mask",
            "Portable luggage scale",
            "Sunglasses case",
            "Minimal backpack"
        ]);

        if (key.includes("fitness")) add([
            "Resistance band set",
            "Yoga mat",
            "Gym water bottle",
            "Workout gloves",
            "Fitness tracker strap",
            "Recovery massage ball"
        ]);

        if (key.includes("music")) add([
            "Wireless earbuds case",
            "Headphone stand",
            "Portable speaker",
            "Audio cable kit",
            "Music-themed merch",
            "Vinyl care kit"
        ]);

        if (key.includes("garden")) add([
            "Planter set",
            "Indoor plant starter kit",
            "Watering can",
            "Garden tool set",
            "Seed collection pack",
            "Plant care kit"
        ]);

        if (key.includes("cook")) add([
            "Non-stick pan",
            "Knife set",
            "Spice rack",
            "Baking starter kit",
            "Meal prep containers",
            "Kitchen storage set"
        ]);

        // Custom interest: generate a few generic-but-related phrases
        const customTokens = tokenize(i).filter(t => t.length >= 4 && !INTEREST_STOPWORDS.has(t));
        if (customTokens.length > 0) {
            const t = customTokens[0];
            add([
                `${t} starter kit`,
                `${t} essentials set`,
                `${t} accessories`,
                `${t} premium pick`
            ]);
        }
    });

    return uniq(ideas).slice(0, 120);
}

function buildCuratedRelatedGifts(interests, budget, avoidTerms, existingIds, neededCount) {
    const ideas = curatedIdeaPhrases(interests);
    const avoid = (avoidTerms || []).map(normalizeText).filter(Boolean);
    const ids = existingIds || new Set();

    const multipliers = [0.28, 0.34, 0.42, 0.5, 0.6, 0.72, 0.85, 0.92];
    const out = [];

    for (let i = 0; i < ideas.length && out.length < neededCount; i++) {
        const name = ideas[i];
        const hay = normalizeText(name);
        if (avoid.some(a => hay.includes(a))) continue;

        const id = `c-${normalizeText(name).replace(/[^a-z0-9]+/g, "-")}-${i + 1}`;
        if (ids.has(id)) continue;

        const price = Math.max(499, Math.min(budget, Math.round((budget * multipliers[i % multipliers.length]) / 10) * 10));
        if (price > budget) continue;

        const gift = {
            id,
            name,
            price,
            image: `https://picsum.photos/seed/${encodeURIComponent(id)}/600/400`,
            categories: ["curated"],
            tags: uniq([...tokenize(name), ...interestKeywords(interests)]),
            eco: false,
            fastDelivery: true,
            description: `Curated pick based on the recipient’s interests: ${interests.join(", ")}.`,
            link: buildShopLink(name),
            matchScore: 78
        };

        if (!giftMatchesInterests(gift, interests)) continue;

        ids.add(id);
        out.push(gift);
    }

    return out;
}

// Tailwind script ready
function initTailwind() {
    // Already included via CDN
}

// Render occasions
function renderOccasions() {
    const grid = document.getElementById("occasion-grid");
    const occasions = [
        {name: "Birthday", icon: "🎂", value: "birthday"},
        {name: "Anniversary", icon: "💍", value: "anniversary"},
        {name: "Diwali", icon: "🪔", value: "diwali"},
        {name: "Raksha Bandhan", icon: "🧵", value: "raksha-bandhan"},
        {name: "Wedding", icon: "💒", value: "wedding"},
        {name: "Baby Shower", icon: "👶", value: "baby-shower"},
        {name: "Office / Farewell", icon: "💼", value: "farewell"}
    ];
    
    grid.innerHTML = occasions.map(o => `
        <div onclick="selectOccasion('${o.value}', this)" 
             class="occasion-card bg-white dark:bg-zinc-900 hover:border-amber-500 border-2 border-transparent rounded-3xl p-8 text-center cursor-pointer transition-all">
            <div class="text-6xl mb-4">${o.icon}</div>
            <p class="font-semibold">${o.name}</p>
        </div>
    `).join("");
}

// Render hobbies
function renderHobbies() {
    const grid = document.getElementById("hobbies-grid");
    const hobbiesList = ["Tech", "Books", "Foodie", "Travel", "Fitness", "Music", "Gardening", "Cooking"];
    
    grid.innerHTML = hobbiesList.map(h => `
            <div onclick="toggleHobby(this)" data-hobby="${h}"
             class="hobby-pill px-6 py-3 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-3xl text-sm cursor-pointer hover:border-amber-400 transition-all">
            ${h}
        </div>
    `).join("");
}

function setHobbySelected(el, selected) {
    el.classList.toggle("!bg-amber-500", selected);
    el.classList.toggle("!text-white", selected);
    el.classList.toggle("!border-amber-500", selected);
}

function toggleHobby(el) {
    const hobby = (el.dataset.hobby || "").trim();
    if (!hobby) return;

    const isSelected = selectedHobbies.includes(hobby);
    if (isSelected) {
        selectedHobbies = selectedHobbies.filter(h => h !== hobby);
        setHobbySelected(el, false);
        updateNextButton();
        return;
    }

    if (selectedHobbies.length >= 3) {
        showToast("Pick up to 3 interests.", "warning");
        return;
    }

    selectedHobbies.push(hobby);
    setHobbySelected(el, true);
    updateNextButton();
}

function addCustomInterest() {
    const input = document.getElementById("interest-input");
    const grid = document.getElementById("hobbies-grid");
    if (!input || !grid) return;

    const value = input.value.trim();
    if (!value) return;

    const normalized = value.replace(/\s+/g, " ");
    const existing = Array.from(grid.querySelectorAll("[data-hobby]")).some(el =>
        (el.dataset.hobby || "").toLowerCase() === normalized.toLowerCase()
    );
    if (existing) {
        input.value = "";
        showToast("That interest is already added.", "info");
        return;
    }

    const pill = document.createElement("div");
    pill.setAttribute("data-hobby", normalized);
    pill.setAttribute("onclick", "toggleHobby(this)");
    pill.className = "hobby-pill px-6 py-3 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-3xl text-sm cursor-pointer hover:border-amber-400 transition-all";
    pill.textContent = normalized;
    grid.appendChild(pill);

    input.value = "";
    toggleHobby(pill);
}

// Select occasion
function selectOccasion(value, el) {
    document.querySelectorAll(".occasion-card").forEach(c => {
        c.classList.remove("!border-amber-500", "ring-2", "ring-amber-300");
    });
    el.classList.add("!border-amber-500", "ring-2", "ring-amber-300");
    selectedOccasion = value;
    userInput.occasion = value;
    updateNextButton();
}

// Step navigation
function showStep(step) {
    currentStep = step;
    document.querySelectorAll(".step-dot").forEach((dot, i) => {
        dot.classList.toggle("active", i + 1 === step);
    });
    
    document.querySelectorAll(".step-content").forEach(content => {
        content.classList.add("hidden");
    });
    document.getElementById(`step-content-${step}`).classList.remove("hidden");
    updateNextButton();
}

function goToStep(step) {
    if (step <= currentStep) showStep(step);
}

function updateNextButton() {
    const btn = document.getElementById("next-btn");
    if (!btn) return;

    const relationship = document.getElementById("relationship");
    const canProceed =
        (currentStep === 1 && !!selectedOccasion) ||
        (currentStep === 2 && !!(relationship && relationship.value) && selectedHobbies.length > 0) ||
        currentStep === 3 ||
        currentStep === 4;

    btn.disabled = !canProceed;
    btn.classList.toggle("opacity-50", !canProceed);
    btn.classList.toggle("cursor-not-allowed", !canProceed);
}

function nextStep() {
    if (currentStep === 1 && !selectedOccasion) {
        showToast("Please choose an occasion to continue.", "warning");
        return;
    }
    if (currentStep === 2 && !document.getElementById("relationship").value) {
        showToast("Please select a relationship to continue.", "warning");
        return;
    }
    if (currentStep === 2 && selectedHobbies.length === 0) {
        showToast("Please select at least 1 main interest to continue.", "warning");
        return;
    }
    
    if (currentStep === 4) {
        generateSuggestions();
        return;
    }
    
    showStep(currentStep + 1);
}

function prevStep() {
    if (currentStep > 1) showStep(currentStep - 1);
}

// Budget slider live update
function initBudgetSlider() {
    const slider = document.getElementById("budget-slider");
    const display = document.getElementById("budget-display");
    
    slider.addEventListener("input", () => {
        display.textContent = `₹${parseInt(slider.value).toLocaleString("en-IN")}`;
    });
}

// Generate AI suggestions
async function generateSuggestions() {
    // Collect all inputs
    userInput = {
        occasion: selectedOccasion,
        relationship: document.getElementById("relationship").value,
        age: document.getElementById("age").value || "30",
        hobbies: selectedHobbies,
        budget: parseInt(document.getElementById("budget-slider").value),
        eco: document.getElementById("eco").checked,
        lastMinute: document.getElementById("last-minute").checked,
        avoid: document.getElementById("avoid-input").value.toLowerCase().split(",").map(s => s.trim()).filter(Boolean)
    };

    // Load a category-focused product pool for strict interest relevance
    const interestCats = interestCategoryHints(userInput.hobbies);
    const categoryPool = await loadProductsForCategories(interestCats);

    const scorePool = (pool) => {
        // Filter & score gifts
        const occK = occasionKeywords(userInput.occasion);
        const intK = interestKeywords(userInput.hobbies);
        const requireInterestMatch = userInput.hobbies && userInput.hobbies.length > 0;

        return pool.map(gift => {
            let score = 40;
            const hay = `${gift.name} ${gift.description} ${(gift.categories || []).join(" ")} ${(gift.tags || []).join(" ")}`.toLowerCase();

            // Hard requirement: only show products matching selected interests
            if (requireInterestMatch && !giftMatchesInterests(gift, userInput.hobbies)) return null;

            // Avoid duplicates (user-provided)
            const avoidHit = userInput.avoid.some(a => hay.includes(a));
            if (avoidHit) return null;

            // Occasion match (keyword-based)
            const occHit = occK.some(k => hay.includes(k));
            if (occHit) score += 22;

            // Hobby overlap
            const hobbyHit = intK.some(k => hay.includes(k));
            if (hobbyHit) score += 18;

            // Budget fit (hard filter later, but scoring helps ordering)
            if (gift.price <= userInput.budget) score += 18;
            if (gift.price > userInput.budget * 1.2) score -= 10;

            // Eco
            if (userInput.eco && gift.eco) score += 10;
            if (userInput.eco && !gift.eco) score -= 6;

            // Fast delivery
            if (userInput.lastMinute && gift.fastDelivery) score += 10;
            if (userInput.lastMinute && !gift.fastDelivery) score -= 10;

            return { ...gift, matchScore: Math.min(98, Math.max(35, score)) };
        }).filter(Boolean);
    };

    let scoredGifts = scorePool(categoryPool);

    // Filter out zero score and sort
    currentGiftsAll = scoredGifts
        // Hard requirement: never show items above budget
        .filter(g => g.price <= userInput.budget)
        .sort((a, b) => b.matchScore - a.matchScore);

    // If filters remove too many items, refill from generic pool (still interest-filtered)
    if (currentGiftsAll.length < MIN_RELATED_PRODUCTS) {
        await loadProducts();
        const genericPool = allGifts;
        const combinedPool = Array.from(new Map([...categoryPool, ...genericPool].map(i => [i.id, i])).values());
        scoredGifts = scorePool(combinedPool);
        currentGiftsAll = scoredGifts
            .filter(g => g.price <= userInput.budget)
            .sort((a, b) => b.matchScore - a.matchScore);
    }

    // Guarantee at least 50 interest-related items by filling with curated related ideas (still respects budget + avoid list).
    if (currentGiftsAll.length < MIN_RELATED_PRODUCTS) {
        const existingIds = new Set(currentGiftsAll.map(g => g.id));
        const curated = buildCuratedRelatedGifts(
            userInput.hobbies,
            userInput.budget,
            userInput.avoid,
            existingIds,
            MIN_RELATED_PRODUCTS - currentGiftsAll.length
        );

        currentGiftsAll = [...currentGiftsAll, ...curated]
            .filter(g => g.price <= userInput.budget)
            .sort((a, b) => b.matchScore - a.matchScore);
    }

    visibleGiftsCount = Math.min(GIFTS_PAGE_SIZE, currentGiftsAll.length);
    currentGifts = currentGiftsAll.slice(0, visibleGiftsCount);

    if (currentGiftsAll.length === 0) {
        showToast("No suggestions under your budget. Try increasing the budget or adjusting filters.", "warning", 3200);
    }
    
    // Show results view
    switchView("results");
    renderGiftGrid();
}

// Render gift cards
function renderGiftGrid() {
    const grid = document.getElementById("gift-grid");
    if (!currentGifts || currentGifts.length === 0) {
        grid.innerHTML = `
            <div class="col-span-full bg-white dark:bg-zinc-950 rounded-3xl p-10 border border-zinc-200 dark:border-zinc-800 text-center">
                <div class="text-4xl mb-3"><i class="fa-solid fa-filter-circle-xmark"></i></div>
                <p class="text-xl font-semibold">No results under your budget</p>
                <p class="mt-2 text-sm text-zinc-600 dark:text-zinc-400">Increase the budget slider or remove filters to see more options.</p>
                <button onclick="switchView('quiz')"
                        class="mt-6 px-7 py-4 rounded-3xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-sm font-semibold">
                    Adjust answers
                </button>
            </div>
        `;
        updateResultsFooter();
        return;
    }
    grid.innerHTML = currentGifts.map((gift, index) => `
        <div onclick="showGiftDetail(${index}, 'index')" 
             class="group bg-white dark:bg-zinc-950 rounded-3xl overflow-hidden shadow-sm hover:shadow-2xl transition-all cursor-pointer border border-zinc-100 dark:border-zinc-800">
            <div class="relative">
                <img src="${gift.image}" alt="${gift.name}" loading="lazy" class="w-full h-64 object-cover">
                ${gift.eco ? `<div class="absolute top-4 right-4 bg-green-500 text-white text-[10px] px-3 py-1 rounded-3xl font-medium flex items-center gap-1"><i class="fa-solid fa-leaf"></i> ECO</div>` : ''}
                ${gift.fastDelivery ? `<div class="absolute top-4 left-4 bg-orange-500 text-white text-[10px] px-3 py-1 rounded-3xl font-medium flex items-center gap-1"><i class="fa-solid fa-bolt"></i> 48hr</div>` : ''}
            </div>
            <div class="p-6">
                <div class="flex justify-between items-start">
                    <div>
                        <p class="font-semibold text-lg leading-tight">${gift.name}</p>
                        <p class="text-amber-500 text-2xl font-bold mt-1">₹${gift.price.toLocaleString("en-IN")}</p>
                    </div>
                    <div class="text-right">
                        <div class="text-xs bg-zinc-100 dark:bg-zinc-800 px-4 py-1 rounded-3xl font-mono">${gift.matchScore}%</div>
                        <p class="text-[10px] text-zinc-400 mt-1">match</p>
                    </div>
                </div>
                
                <div class="mt-6 text-xs text-zinc-500 line-clamp-2">${gift.description}</div>
                
                <button onclick="event.stopImmediatePropagation(); window.open('${gift.link}', '_blank');" 
                        class="mt-6 w-full py-4 bg-zinc-900 hover:bg-black dark:bg-white dark:text-zinc-900 rounded-2xl text-sm font-semibold">
                    Buy on Amazon / Flipkart
                </button>
            </div>
        </div>
    `).join("");

    updateResultsFooter();
}

function updateResultsFooter() {
    const countEl = document.getElementById("results-count");
    const btn = document.getElementById("load-more-btn");

    const total = currentGiftsAll.length || currentGifts.length || 0;
    const showing = currentGifts.length || 0;

    if (countEl) {
        countEl.textContent = total > 0 ? `Showing ${showing} of ${total} suggestions` : "";
    }

    if (btn) {
        const canLoadMore = total > showing;
        btn.classList.toggle("hidden", !canLoadMore);
        btn.disabled = !canLoadMore;
    }
}

function loadMoreGifts() {
    const total = currentGiftsAll.length || 0;
    if (!total) return;

    visibleGiftsCount = Math.min(total, visibleGiftsCount + GIFTS_PAGE_SIZE);
    currentGifts = currentGiftsAll.slice(0, visibleGiftsCount);
    renderGiftGrid();
}

// Show single gift modal (with mock customisation)
function showGiftDetail(key, mode = "id") {
    const giftByIndex = mode === "index" && Number.isInteger(key) ? currentGifts[key] : null;
    const giftById = currentGifts.find(g => g.id === key) || allGifts.find(g => g.id === key);
    const gift = giftByIndex || giftById;
    if (!gift) return;
    
    const modal = document.getElementById("gift-modal");
    const content = document.getElementById("gift-modal-content");
    if (!modal || !content) return;

    content.innerHTML = `
        <div class="relative">
            <img src="${gift.image}" alt="${gift.name}" loading="lazy" class="w-full h-80 object-cover">
            <button onclick="closeModal()" aria-label="Close"
                    class="absolute top-5 right-5 w-10 h-10 bg-black/70 hover:bg-black text-white rounded-2xl flex items-center justify-center text-xl">
                <i class="fa-solid fa-xmark"></i>
            </button>
        </div>
        
        <div class="p-7">
            <div class="flex justify-between gap-6">
                <div>
                    <h3 class="text-2xl font-bold leading-tight">${gift.name}</h3>
                    <p class="text-3xl font-semibold text-amber-500 mt-1">₹${gift.price.toLocaleString("en-IN")}</p>
                </div>
                <div class="text-right">
                    <div class="inline-flex items-center bg-emerald-100 dark:bg-emerald-900 text-emerald-700 dark:text-emerald-300 px-4 py-2 rounded-3xl text-sm font-medium">
                        ${gift.matchScore}% match
                    </div>
                </div>
            </div>
            
            <p class="mt-5 text-sm text-zinc-600 dark:text-zinc-400">${gift.description}</p>
            
            <div class="mt-7 border-t border-zinc-200 dark:border-zinc-800 pt-6">
                <p class="font-medium text-sm mb-3">Personalisation preview</p>
                <div class="flex gap-3">
                    <input id="custom-text" type="text" placeholder="Add a name (optional)"
                           class="flex-1 px-4 py-3 border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 rounded-2xl focus:outline-none focus:ring-2 focus:ring-amber-500">
                    <button onclick="previewCustom()"
                            class="px-5 bg-amber-500 hover:bg-amber-600 text-white rounded-2xl font-semibold text-sm">
                        Preview
                    </button>
                </div>
            </div>
            
            <div class="mt-6 flex gap-3">
                <button onclick="window.open('${gift.link}', '_blank'); closeModal()"
                        class="flex-1 py-4 bg-zinc-900 hover:bg-black text-white dark:bg-white dark:text-zinc-900 rounded-2xl font-semibold text-sm">
                    Buy now
                </button>
                <button onclick="closeModal()"
                        class="flex-1 py-4 border border-zinc-200 dark:border-zinc-700 rounded-2xl font-medium text-sm hover:bg-zinc-50 dark:hover:bg-zinc-800">
                    Close
                </button>
            </div>
        </div>
    `;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
}

function previewCustom() {
    const text = document.getElementById("custom-text").value;
    if (!text) return;
    showToast(`Preview set to: "${text}"`, "success");
}

function closeModal() {
    const modal = document.getElementById("gift-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
}

// Render trends (simple, hardcoded demo)
function formatMoney(amount, currencyId) {
    if (typeof amount !== "number" || !Number.isFinite(amount)) return "";
    const c = (currencyId || "").toString().toUpperCase();
    const symbol = c === "USD" ? "$" : c === "INR" ? "₹" : c === "EUR" ? "€" : c === "GBP" ? "£" : "";
    if (symbol) return `${symbol}${amount.toLocaleString()}`;
    return c ? `${c} ${amount.toLocaleString()}` : amount.toLocaleString();
}

async function fetchTrendingGifts(minItems = TRENDS_MIN_ITEMS) {
    const cached = readCache(TRENDS_CACHE_KEY, TRENDS_CACHE_TTL_MS);
    if (Array.isArray(cached) && cached.length >= minItems) return cached.slice(0, minItems);

    const uniqBy = (items, keyFn) => {
        const seen = new Set();
        const out = [];
        (items || []).forEach(it => {
            if (!it) return;
            const k = keyFn(it);
            if (!k || seen.has(k)) return;
            seen.add(k);
            out.push(it);
        });
        return out;
    };

    const normalizeImg = (img, seed) => {
        const s = (img || "").toString().trim();
        if (s) return s;
        return `https://picsum.photos/seed/${encodeURIComponent(seed || "trend")}/600/400`;
    };

    const mapGiftToTrend = (gift) => {
        const name = gift?.name || "Gift idea";
        const link = gift?.link || buildShopLink(name);
        const price = Number(gift?.price) || 0;
        return {
            name,
            price,
            currency: "INR",
            img: normalizeImg(gift?.image, gift?.id || name),
            link
        };
    };

    const pickRandom = (arr, count) => {
        const a = Array.isArray(arr) ? [...arr] : [];
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a.slice(0, Math.max(0, count));
    };

    const buildFallbackTrends = async (neededCount, existing = []) => {
        const existingKeys = new Set((existing || []).map(x => x?.link || x?.name).filter(Boolean));
        const out = [...(existing || [])];

        await loadProducts().catch(() => {});
        const fromProducts = pickRandom(allGifts || [], neededCount * 2)
            .map(mapGiftToTrend)
            .filter(t => {
                const k = t.link || t.name;
                if (!k || existingKeys.has(k)) return false;
                existingKeys.add(k);
                return true;
            });
        out.push(...fromProducts);

        if (out.length < neededCount) {
            const curated = buildCuratedRelatedGifts(
                DEFAULT_TRENDS_INTERESTS,
                DEFAULT_TRENDS_BUDGET,
                [],
                new Set(),
                neededCount - out.length
            ).map(mapGiftToTrend);

            curated.forEach(t => {
                const k = t.link || t.name;
                if (!k || existingKeys.has(k)) return;
                existingKeys.add(k);
                out.push(t);
            });
        }

        while (out.length < neededCount) {
            const i = out.length + 1;
            const name = `Trending gift idea #${i}`;
            out.push({
                name,
                price: 999 + i * 10,
                currency: "INR",
                img: normalizeImg("", `fallback-${i}`),
                link: buildShopLink(name)
            });
        }

        return out.slice(0, neededCount);
    };

    // MercadoLibre: best-effort (falls back if blocked/unreachable).
    const site = "MLA";

    const fromMercadoLibreTrends = async () => {
        const trendsRes = await fetch(`https://api.mercadolibre.com/sites/${site}/trends/search`);
        if (!trendsRes.ok) throw new Error(`Trends request failed: ${trendsRes.status}`);
        const trends = await trendsRes.json();
        const terms = (Array.isArray(trends) ? trends : [])
            .map(t => (t && (t.keyword || t))?.toString?.() || "")
            .map(s => s.trim())
            .filter(Boolean)
            .slice(0, 12);

        const lookups = terms.map(async (term) => {
            const res = await fetch(`https://api.mercadolibre.com/sites/${site}/search?q=${encodeURIComponent(term)}&limit=6`);
            if (!res.ok) return [];
            const data = await res.json();
            const items = data && Array.isArray(data.results) ? data.results : [];
            return items.map(item => ({
                name: item?.title || term,
                price: Number(item?.price) || 0,
                currency: item?.currency_id || "",
                img: normalizeImg(item?.thumbnail, item?.id || term),
                link: item?.permalink || buildShopLink(term)
            }));
        });

        const flat = (await Promise.all(lookups)).flat();
        return uniqBy(flat, x => x.link || x.name);
    };

    const fromMercadoLibreSearch = async () => {
        const seedQueries = ["gift", "birthday gift", "wireless earbuds", "perfume", "watch", "home decor"];
        const lookups = seedQueries.map(async (q) => {
            const res = await fetch(`https://api.mercadolibre.com/sites/${site}/search?q=${encodeURIComponent(q)}&limit=12`);
            if (!res.ok) return [];
            const data = await res.json();
            const items = data && Array.isArray(data.results) ? data.results : [];
            return items.map(item => ({
                name: item?.title || q,
                price: Number(item?.price) || 0,
                currency: item?.currency_id || "",
                img: normalizeImg(item?.thumbnail, item?.id || q),
                link: item?.permalink || buildShopLink(q)
            }));
        });

        const flat = (await Promise.all(lookups)).flat();
        return uniqBy(flat, x => x.link || x.name);
    };

    let results = [];
    try {
        results = await fromMercadoLibreTrends();
    } catch (e) {
        console.warn(e);
    }

    if (results.length < minItems) {
        try {
            const more = await fromMercadoLibreSearch();
            results = uniqBy([...results, ...more], x => x.link || x.name);
        } catch (e) {
            console.warn(e);
        }
    }

    if (results.length < minItems) {
        results = await buildFallbackTrends(minItems, results);
    } else {
        results = results.slice(0, minItems);
    }

    writeCache(TRENDS_CACHE_KEY, results);
    return results;
}

function renderTrends() {
    const grid = document.getElementById("trends-grid");
    if (!grid) return;

    grid.innerHTML = Array.from({ length: 6 }).map(() => `
        <div class="bg-white dark:bg-zinc-950 rounded-3xl overflow-hidden border border-zinc-100 dark:border-zinc-800">
            <div class="w-full h-56 bg-zinc-100 dark:bg-zinc-900 animate-pulse"></div>
            <div class="p-6 space-y-3">
                <div class="h-4 bg-zinc-100 dark:bg-zinc-900 animate-pulse rounded"></div>
                <div class="h-4 w-24 bg-zinc-100 dark:bg-zinc-900 animate-pulse rounded"></div>
                <div class="h-10 bg-zinc-100 dark:bg-zinc-900 animate-pulse rounded-3xl"></div>
            </div>
        </div>
    `).join("");

    fetchTrendingGifts().then(trends => {
        grid.innerHTML = trends.map(t => `
            <div class="bg-white dark:bg-zinc-950 rounded-3xl overflow-hidden border border-zinc-100 dark:border-zinc-800">
                <img src="${t.img}" alt="${t.name}" loading="lazy" class="w-full h-56 object-cover">
                <div class="p-6">
                    <p class="font-semibold leading-snug">${t.name}</p>
                    <p class="text-amber-500 text-xl font-semibold mt-1">${formatMoney(t.price, t.currency)}</p>
                    <button onclick="window.open('${t.link}', '_blank')" 
                            class="mt-6 w-full py-4 text-sm border border-zinc-200 dark:border-zinc-800 rounded-3xl hover:border-amber-500 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                        View
                    </button>
                </div>
            </div>
        `).join("");
    }).catch(() => {
        const fallback = Array.from({ length: TRENDS_MIN_ITEMS }).map((_, i) => {
            const name = `Trending gift idea #${i + 1}`;
            return {
                name,
                price: 999 + i * 10,
                currency: "INR",
                img: `https://picsum.photos/seed/${encodeURIComponent(`trend-${i + 1}`)}/600/400`,
                link: buildShopLink(name)
            };
        });

        grid.innerHTML = fallback.map(t => `
            <div class="bg-white dark:bg-zinc-950 rounded-3xl overflow-hidden border border-zinc-100 dark:border-zinc-800">
                <img src="${t.img}" alt="${t.name}" loading="lazy" class="w-full h-56 object-cover">
                <div class="p-6">
                    <p class="font-semibold leading-snug">${t.name}</p>
                    <p class="text-amber-500 text-xl font-semibold mt-1">${formatMoney(t.price, t.currency)}</p>
                    <button onclick="window.open('${t.link}', '_blank')" 
                            class="mt-6 w-full py-4 text-sm border border-zinc-200 dark:border-zinc-800 rounded-3xl hover:border-amber-500 hover:bg-zinc-50 dark:hover:bg-zinc-900">
                        View
                    </button>
                </div>
            </div>
        `).join("");
        showToast("Couldn’t load trending products right now.", "warning", 2600);
    });
}

// Saved profiles
function renderProfiles() {
    const container = document.getElementById("profiles-list");
    container.innerHTML = savedProfiles.map((profile, index) => `
        <div onclick="loadProfile(${index})" 
             class="relative bg-white dark:bg-zinc-950 rounded-3xl p-8 cursor-pointer hover:ring-2 hover:ring-amber-400 border border-zinc-100 dark:border-zinc-800">
            <button onclick="event.stopPropagation(); deleteProfile(${index})" aria-label="Delete profile"
                    class="absolute top-4 right-4 w-10 h-10 rounded-2xl border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900 flex items-center justify-center">
                <i class="fa-solid fa-trash text-sm"></i>
            </button>
            <div class="text-5xl mb-6">${profile.emoji || "👤"}</div>
            <p class="font-semibold text-2xl">${profile.name}</p>
            <p class="text-sm text-zinc-400 mt-1">${profile.relationship} • ₹${profile.budget}</p>
        </div>
    `).join("");
}

async function saveCurrentProfile() {
    const name = await openDialog({
        title: "Save profile",
        message: "Give this recipient a short name (e.g., Mom, Rahul, Boss).",
        input: { placeholder: "Profile name", defaultValue: "Mom", hint: "This will appear in Saved Profiles." },
        okText: "Save",
        cancelText: "Cancel"
    });
    if (!name) return;
    
    savedProfiles.push({
        name: name,
        relationship: userInput.relationship,
        budget: userInput.budget,
        occasion: userInput.occasion,
        emoji: "🎁"
    });
    
    localStorage.setItem("giftProfiles", JSON.stringify(savedProfiles));
    renderProfiles();
    showToast(`Saved "${name}" to profiles.`, "success");
}

async function createNewProfile() {
    const name = await openDialog({
        title: "Create profile",
        message: "Create a new empty profile.",
        input: { placeholder: "Profile name", defaultValue: "", hint: "" },
        okText: "Create",
        cancelText: "Cancel"
    });
    if (!name) return;
    savedProfiles.push({name: name, relationship: "Custom", budget: 5000, emoji: "👤"});
    localStorage.setItem("giftProfiles", JSON.stringify(savedProfiles));
    renderProfiles();
    showToast(`Created "${name}".`, "success");
}

function loadProfile(index) {
    const profile = savedProfiles[index];
    showToast(`Loaded "${profile.name}" (demo: quiz autofill not implemented).`, "info");
    switchView("quiz");
}

async function deleteProfile(index) {
    const profile = savedProfiles[index];
    if (!profile) return;

    const ok = await openDialog({
        title: "Delete profile?",
        message: `Delete "${profile.name}"? This can't be undone.`,
        okText: "Delete",
        cancelText: "Cancel"
    });

    if (!ok) return;

    savedProfiles.splice(index, 1);
    localStorage.setItem("giftProfiles", JSON.stringify(savedProfiles));
    renderProfiles();
    showToast(`Deleted "${profile.name}".`, "success");
}

// View switcher
function switchView(view) {
    document.querySelectorAll(".view").forEach(v => v.classList.add("hidden"));
    document.getElementById(view + "-view").classList.remove("hidden");
    
    // Refresh active nav
    document.querySelectorAll(".nav-link").forEach(link => {
        link.classList.toggle("active", link.getAttribute("onclick").includes(view));
    });
    
    if (view === "trends") renderTrends();
    if (view === "profiles") renderProfiles();
}

// Dark mode
function syncThemeIcon() {
    const icon = document.getElementById("theme-icon");
    if (!icon) return;

    const isDark = document.documentElement.classList.contains("dark");
    icon.classList.toggle("fa-sun", isDark);
    icon.classList.toggle("fa-moon", !isDark);
}

function toggleDarkMode() {
    const isDark = document.documentElement.classList.toggle("dark");
    localStorage.setItem("theme", isDark ? "dark" : "light");
    syncThemeIcon();
}

function hideToast() {
    const toast = document.getElementById("toast");
    if (!toast) return;
    toast.classList.add("hidden");
}

function showToast(message, kind = "info", timeoutMs = 2600) {
    const toast = document.getElementById("toast");
    const text = document.getElementById("toast-text");
    const icon = document.getElementById("toast-icon");
    if (!toast || !text || !icon) return;

    if (toastTimer) clearTimeout(toastTimer);

    const iconMap = {
        info: "fa-circle-info",
        success: "fa-circle-check",
        warning: "fa-triangle-exclamation",
        error: "fa-circle-xmark"
    };

    const iconClass = iconMap[kind] || iconMap.info;
    icon.innerHTML = `<i class="fa-solid ${iconClass}"></i>`;

    text.textContent = message;
    toast.classList.remove("hidden");

    toastTimer = setTimeout(() => hideToast(), timeoutMs);
}

function closeDialog(result) {
    const dialog = document.getElementById("dialog");
    if (!dialog) return;
    dialog.classList.add("hidden");

    const resolve = dialogResolve;
    dialogResolve = null;
    if (resolve) resolve(result);
}

function openDialog({ title, message, input, okText = "OK", cancelText = "Cancel" }) {
    const dialog = document.getElementById("dialog");
    const titleEl = document.getElementById("dialog-title");
    const messageEl = document.getElementById("dialog-message");
    const okBtn = document.getElementById("dialog-ok");
    const cancelBtn = document.getElementById("dialog-cancel");
    const inputWrap = document.getElementById("dialog-input-wrap");
    const inputEl = document.getElementById("dialog-input");
    const hintEl = document.getElementById("dialog-hint");

    if (!dialog || !titleEl || !messageEl || !okBtn || !cancelBtn || !inputWrap || !inputEl || !hintEl) {
        return Promise.resolve(null);
    }

    if (dialogResolve) closeDialog(null);

    titleEl.textContent = title || "";
    messageEl.textContent = message || "";

    okBtn.textContent = okText;
    cancelBtn.textContent = cancelText;

    if (input) {
        inputWrap.classList.remove("hidden");
        inputEl.value = input.defaultValue || "";
        inputEl.placeholder = input.placeholder || "";
        hintEl.textContent = input.hint || "";
        setTimeout(() => inputEl.focus(), 0);
    } else {
        inputWrap.classList.add("hidden");
        inputEl.value = "";
        inputEl.placeholder = "";
        hintEl.textContent = "";
    }

    dialog.classList.remove("hidden");

    return new Promise(resolve => {
        dialogResolve = resolve;

        const onCancel = () => {
            cleanup();
            closeDialog(null);
        };

        const onOk = () => {
            const value = input ? inputEl.value.trim() : true;
            cleanup();
            closeDialog(value || null);
        };

        const onKeyDown = (e) => {
            if (e.key === "Escape") {
                e.preventDefault();
                onCancel();
            }
            if (e.key === "Enter" && input) {
                e.preventDefault();
                onOk();
            }
        };

        const onBackdrop = (e) => {
            if (e.target === dialog) onCancel();
        };

        const cleanup = () => {
            okBtn.removeEventListener("click", onOk);
            cancelBtn.removeEventListener("click", onCancel);
            dialog.removeEventListener("click", onBackdrop);
            document.removeEventListener("keydown", onKeyDown);
        };

        okBtn.addEventListener("click", onOk);
        cancelBtn.addEventListener("click", onCancel);
        dialog.addEventListener("click", onBackdrop);
        document.addEventListener("keydown", onKeyDown);
    });
}

// Mobile menu
function toggleMobileMenu() {
    const menu = document.getElementById("mobile-menu");
    menu.classList.toggle("hidden");
}

// Keyboard support
document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
        const modal = document.getElementById("gift-modal");
        if (modal && !modal.classList.contains("hidden")) closeModal();
    }
    if (e.key === "/" && document.getElementById("quiz-view").classList.contains("hidden") === false) {
        document.getElementById("avoid-input").focus();
    }
});

// INITIALISE EVERYTHING
function initializeApp() {
    // Tailwind already loaded
    renderOccasions();
    renderHobbies();
    initBudgetSlider();
    showStep(1);

    const relationship = document.getElementById("relationship");
    if (relationship) relationship.addEventListener("change", updateNextButton);

    const interestInput = document.getElementById("interest-input");
    if (interestInput) {
        interestInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
                e.preventDefault();
                addCustomInterest();
            }
        });
    }
    
    // Default to home
    switchView("home");
    syncThemeIcon();

    // Warm up products in background (no-key public API)
    loadProducts();
    
    // Keyboard hint
    console.log("%cGifty ready! Press / in quiz to jump to avoid field", "color:#f59e0b; font-size:10px");
}

window.onload = initializeApp;
