/**
 * Golden Corn - Customer Web App (app.js)
 * Modern, responsive ordering experience with live cart, payments, and order tracking.
 */

// State
let menuData = [];
let storeSettings = {};
let cart = [];
let currentPlateItem = null;
let selectedOptionIds = [];
let currentModalQty = 1;
let currentTrackingOrderNumber = null;
let trackingInterval = null;
let pendingOrderPayload = null;

// Initialize
document.addEventListener("DOMContentLoaded", () => {
    loadSettings();
    loadMenu();
    loadCartFromStorage();
    setupEventListeners();
    checkUrlForOrderTracking();
});

// 1. Load Settings & Render Store Information
async function loadSettings() {
    try {
        const res = await fetch("/api/settings");
        if (res.ok) {
            storeSettings = await res.json();
            renderStoreSettings();
        }
    } catch (err) {
        console.error("Failed to load settings:", err);
    }
}

function isLiveInvoiceEnabled() {
    return !!(
        storeSettings &&
        storeSettings.AmegoEnabled === "true" &&
        storeSettings.AmegoSandboxMode !== "true" &&
        storeSettings.AmegoUberEatsOnly === "false"
    );
}

function renderStoreSettings() {
    const invSec = document.getElementById("checkoutInvoiceSection");
    if (invSec) {
        invSec.style.display = isLiveInvoiceEnabled() ? "block" : "none";
    }

    const annEl = document.getElementById("announcementText");
    if (annEl && storeSettings.Announcement) {
        annEl.textContent = storeSettings.Announcement;
    }
    
    const isStoreOpen = storeSettings.IsOpen !== "false" && storeSettings.IsOpen !== false;
    const isLiveOpen = isStoreOpen && (storeSettings.IsLiveOpen === "true" || storeSettings.IsLiveOpen === true);
    const statusPill = document.getElementById("storeStatusPill");
    if (statusPill) {
        if (!isStoreOpen) {
            statusPill.className = "status-pill closed";
            statusPill.innerHTML = `<span class="status-dot"></span>今日公休 / 暫停接單`;
        } else if (isLiveOpen) {
            statusPill.className = "status-pill open";
            statusPill.innerHTML = `<span class="status-dot"></span>現場營業中 · 現點現烤`;
        } else {
            statusPill.className = "status-pill preorder";
            statusPill.innerHTML = `<span class="status-dot" style="background:#f59e0b;"></span>開放預約取餐 · 營業時段出餐`;
        }
    }

    if (document.getElementById("storeInfoName") && storeSettings.StoreName) {
        document.getElementById("storeInfoName").textContent = storeSettings.StoreName;
    }
    if (document.getElementById("storeInfoBrandTitle") && storeSettings.StoreName) {
        document.getElementById("storeInfoBrandTitle").textContent = storeSettings.StoreName;
    }
    if (document.getElementById("storeInfoStyle") && storeSettings.BrandSub) {
        document.getElementById("storeInfoStyle").textContent = storeSettings.BrandSub;
    }
    if (document.getElementById("storeInfoPhone") && storeSettings.Phone) {
        document.getElementById("storeInfoPhone").textContent = storeSettings.Phone;
    }
    if (document.getElementById("storeInfoAddress") && storeSettings.Address) {
        document.getElementById("storeInfoAddress").textContent = storeSettings.Address;
    }
    if (document.getElementById("storeInfoHours") && storeSettings.BusinessHours) {
        document.getElementById("storeInfoHours").textContent = storeSettings.BusinessHours;
    }

    // Entrance Popup Notice (臨時公休 / 重要進站公告)
    if (storeSettings.PopupNoticeEnabled === "true" || storeSettings.PopupNoticeEnabled === true) {
        openEntranceNoticeModal(storeSettings.PopupNoticeTitle, storeSettings.PopupNoticeContent);
    }
}

function openEntranceNoticeModal(title, body) {
    const m = document.getElementById("entranceNoticeBackdrop");
    if (!m) return;
    if (title && document.getElementById("entranceNoticeTitle")) document.getElementById("entranceNoticeTitle").textContent = title;
    if (body && document.getElementById("entranceNoticeBody")) document.getElementById("entranceNoticeBody").textContent = body;
    m.style.display = "flex";
    m.classList.add("show");
}

function closeEntranceNoticeModal() {
    const m = document.getElementById("entranceNoticeBackdrop");
    if (m) {
        m.style.display = "none";
        m.classList.remove("show");
    }
}

// 2. Load Menu
async function loadMenu() {
    const menuContainer = document.getElementById("menuContainer");
    if (!menuContainer) return;
    
    menuContainer.innerHTML = `
        <div style="text-align:center; padding: 40px 0; color: var(--gc-green-primary);">
            <div style="font-size:24px; font-weight:800;">🌽 菜單載入中...</div>
            <div style="font-size:13px; color:var(--gc-text-muted); margin-top:6px;">Delicious Texas BBQ is loading</div>
        </div>
    `;

    try {
        const res = await fetch("/api/menu");
        if (!res.ok) throw new Error("Failed to fetch menu");
        menuData = await res.json();
        renderMenuTabs();
        renderMenuItems();
    } catch (err) {
        console.error("Error loading menu:", err);
        menuContainer.innerHTML = `
            <div style="text-align:center; padding: 40px 0; color: #b91c1c;">
                <div style="font-size:18px; font-weight:800;">載入菜單失敗，請重新整理頁面</div>
            </div>
        `;
    }
}

// 3. Render Menu Tabs
function renderMenuTabs() {
    const tabsContainer = document.getElementById("categoryTabs");
    if (!tabsContainer) return;

    let html = `<button class="tab-btn active" data-cat="all" onclick="filterCategory('all', this)">🔥 全部餐點</button>`;
    
    menuData.forEach(cat => {
        let icon = "🍖";
        if (cat.name.includes("小點") || cat.name.includes("點心")) icon = "🍟";
        if (cat.name.includes("蔬菜")) icon = "🥦";
        if (cat.name.includes("綠葉") || cat.name.includes("沙拉")) icon = "🥗";
        if (cat.name.includes("醬料")) icon = "🥣";
        html += `<button class="tab-btn" data-cat="${cat.id}" onclick="filterCategory('${cat.id}', this)">${icon} ${cat.name}</button>`;
    });

    tabsContainer.innerHTML = html;
}

// 4. Render Menu Items
function renderMenuItems(filterCatId = "all", searchQuery = "") {
    const container = document.getElementById("menuContainer");
    if (!container) return;

    let html = "";

    menuData.forEach(cat => {
        if (filterCatId !== "all" && cat.id.toString() !== filterCatId.toString()) {
            return;
        }

        let items = cat.menuItems || [];
        if (searchQuery.trim()) {
            const q = searchQuery.toLowerCase().trim();
            items = items.filter(i => 
                i.name.toLowerCase().includes(q) || 
                (i.englishName && i.englishName.toLowerCase().includes(q)) ||
                (i.description && i.description.toLowerCase().includes(q))
            );
        }

        if (items.length === 0) return;

        html += `
            <section class="category-section" id="cat-section-${cat.id}">
                <div class="category-header">
                    <h2 class="category-title">${cat.name}</h2>
                    <div class="category-subtitle">${cat.englishName}</div>
                    ${cat.description ? `<p class="category-note">${cat.description}</p>` : ''}
                </div>
        `;

        if (cat.name.includes("美式餐盤")) {
            html += `
                <div class="plate-included-banner">
                    <div>
                        <strong>美式餐盤皆附：</strong>嫩葉生菜 + 美式自選配料（5選1，可於點餐時挑選或加購小米飯）
                    </div>
                </div>
            `;
        }

        html += `<div class="menu-grid">`;

        items.forEach(item => {
            const hasOptions = Boolean(item.optionGroups && item.optionGroups.length > 0);
            const isManaged = item.stockQuantity !== null && item.stockQuantity !== undefined;
            const isSoldOut = !item.isAvailable || (isManaged && item.stockQuantity <= 0);

            let stockBadge = "";
            if (!isSoldOut && isManaged) {
                if (item.stockQuantity <= 5) {
                    stockBadge = `<span class="stock-badge-low">🔥 僅剩 ${item.stockQuantity} 份</span>`;
                } else {
                    stockBadge = `<span class="stock-badge-normal">限量剩 ${item.stockQuantity} 份</span>`;
                }
            }

            html += `
                <div class="menu-card ${isSoldOut ? 'sold-out' : ''}" data-id="${item.id}" onclick="${isSoldOut ? '' : `handleItemClick(${item.id})`}">
                    <div>
                        <div class="card-top">
                            <div>
                                <div class="item-name">${item.name}</div>
                                <div class="item-english">${item.englishName || ''}</div>
                            </div>
                            <div style="display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
                                ${item.badge ? `<span class="item-badge">${item.badge}</span>` : ''}
                                ${stockBadge}
                            </div>
                        </div>
                        <p class="item-description">${item.description || ''}</p>
                    </div>
                    <div class="card-bottom">
                        <div class="item-price">
                            <span class="item-price-unit">NT$</span>${item.price}
                        </div>
                        ${!isSoldOut ? `
                            <button class="btn-add-item" onclick="event.stopPropagation(); handleItemClick(${item.id})">
                                <span>${hasOptions ? '選擇配料' : '加入'}</span>
                                <span style="font-size:16px; margin-left:2px;">+</span>
                            </button>
                        ` : `
                            <button class="btn-add-item sold-out" disabled onclick="event.stopPropagation();">今日已售完</button>
                        `}
                    </div>
                </div>
            `;
        });

        html += `</div></section>`;
    });

    if (html === "") {
        html = `
            <div style="text-align:center; padding: 60px 0; color: var(--gc-text-muted);">
                <div style="font-size:32px; margin-bottom:8px;">🔍</div>
                <div style="font-size:16px; font-weight:700;">找不到符合的餐點</div>
                <div style="font-size:13px; margin-top:4px;">請嘗試更換關鍵字或點選其他分類</div>
            </div>
        `;
    }

    container.innerHTML = html;
}

function filterCategory(catId, btnElement) {
    document.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
    if (btnElement) btnElement.classList.add("active");

    const searchInput = document.getElementById("menuSearchInput");
    const query = searchInput ? searchInput.value : "";
    renderMenuItems(catId, query);
}

function toggleSearchBox() {
    const box = document.getElementById("searchBoxContainer");
    const input = document.getElementById("menuSearchInput");
    if (box) {
        box.classList.toggle("show");
        if (box.classList.contains("show") && input) {
            input.focus();
        }
    }
}

function handleSearchInput(input) {
    const activeTab = document.querySelector(".tab-btn.active");
    const catId = activeTab ? activeTab.getAttribute("data-cat") : "all";
    renderMenuItems(catId, input.value);
}

function openStoreInfoModal() {
    const backdrop = document.getElementById("storeInfoModalBackdrop");
    if (backdrop) backdrop.classList.add("show");
}

function closeStoreInfoModal() {
    const backdrop = document.getElementById("storeInfoModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
}

// 5. Handle Item Add / Modal Popup
function handleItemClick(itemId) {
    let targetItem = null;
    let parentCat = null;
    for (let cat of menuData) {
        let found = (cat.menuItems || []).find(i => i.id === itemId);
        if (found) {
            targetItem = found;
            parentCat = cat;
            break;
        }
    }

    if (!targetItem) return;

    const isManaged = targetItem.stockQuantity !== null && targetItem.stockQuantity !== undefined;
    const isSoldOut = !targetItem.isAvailable || (isManaged && targetItem.stockQuantity <= 0);

    if (isSoldOut) {
        showToast(`很抱歉！「${targetItem.name}」今日已售完！`);
        return;
    }

    const hasOptions = Boolean(targetItem.optionGroups && targetItem.optionGroups.length > 0);

    if (hasOptions) {
        openPlateOptionsModal(targetItem);
    } else {
        const inCartTotal = cart.filter(c => c.menuItemId === targetItem.id).reduce((s, c) => s + c.quantity, 0);
        if (isManaged && inCartTotal + 1 > targetItem.stockQuantity) {
            showToast(`很抱歉！「${targetItem.name}」今日庫存僅剩 ${targetItem.stockQuantity} 份，已達購買上限！`);
            return;
        }

        addToCart({
            menuItemId: targetItem.id,
            name: targetItem.name,
            englishName: targetItem.englishName,
            price: targetItem.price,
            quantity: 1,
            selectedOptions: [],
            selectedOptionItemIds: [],
            itemNote: "",
            optionsSummary: ""
        });
        showToast(`已將「${targetItem.name}」加入購物車`);
    }
}

function isOptionEffectivelyAvailable(opt) {
    if (!opt) return false;
    const isManaged = opt.stockQuantity !== null && opt.stockQuantity !== undefined;
    return !!opt.isAvailable && (!isManaged || opt.stockQuantity > 0);
}

function getOptionInCartCount(groupName, optionName) {
    return cart.reduce((sum, c) => {
        const matched = (c.selectedOptions || []).some(so =>
            so.optionName === optionName && (!groupName || !so.optionGroupName || so.optionGroupName === groupName)
        );
        return sum + (matched ? c.quantity : 0);
    }, 0);
}

function findOptionMetaByGroupAndName(groupName, optionName) {
    for (let cat of menuData) {
        for (let m of (cat.menuItems || [])) {
            for (let g of (m.optionGroups || [])) {
                if (!groupName || g.name === groupName) {
                    const found = (g.options || []).find(o => o.name === optionName);
                    if (found) return found;
                }
            }
        }
    }
    return null;
}

function openPlateOptionsModal(item) {
    const isManaged = item.stockQuantity !== null && item.stockQuantity !== undefined;
    const isSoldOut = !item.isAvailable || (isManaged && item.stockQuantity <= 0);

    if (isSoldOut) {
        showToast(`很抱歉！「${item.name}」今日已售完！`);
        return;
    }

    currentPlateItem = item;
    selectedOptionIds = [];
    currentModalQty = 1;

    if (item.optionGroups) {
        item.optionGroups.forEach(g => {
            if (g.isRequired && g.options && g.options.length > 0) {
                const firstAvailable = g.options.find(o => isOptionEffectivelyAvailable(o));
                if (firstAvailable) {
                    selectedOptionIds.push(firstAvailable.id);
                }
            }
        });
    }

    const nameEl = document.getElementById("modalItemName");
    if (nameEl) {
        let stockHint = "";
        if (isManaged) {
            stockHint = item.stockQuantity <= 5 ? ` <span style="font-size:12px; color:#dc2626; font-weight:800;">(剩餘 ${item.stockQuantity} 份)</span>` : ` <span style="font-size:12px; color:#2563eb; font-weight:700;">(剩餘 ${item.stockQuantity} 份)</span>`;
        }
        nameEl.innerHTML = `${item.name}${stockHint}`;
    }

    const engEl = document.getElementById("modalItemEnglish");
    if (engEl) engEl.textContent = item.englishName || "";

    const noteEl = document.getElementById("modalItemNote");
    if (noteEl) noteEl.value = "";

    const qtyEl = document.getElementById("modalQtyDisplay");
    if (qtyEl) qtyEl.textContent = "1";

    renderOptionGroupsInModal(item);
    updateModalPriceCalculation();

    const backdrop = document.getElementById("optionsModalBackdrop");
    if (backdrop) {
        backdrop.classList.add("show");
    }
}

function closeOptionsModal() {
    const backdrop = document.getElementById("optionsModalBackdrop");
    if (backdrop) {
        backdrop.classList.remove("show");
    }
    currentPlateItem = null;
}

function renderOptionGroupsInModal(item) {
    const container = document.getElementById("modalOptionGroupsContainer");
    if (!container) return;

    let html = "";

    if (item.requiresPlateSides || (item.name && item.name.includes("排")) || (item.name && item.name.includes("牛胸肉"))) {
        html += `
            <div style="background:#eef3ec; padding:10px 12px; border-radius:8px; font-size:13px; color:var(--gc-green-dark); margin-bottom:14px; display:flex; align-items:center; gap:6px;">
                <strong>標配：</strong>美式餐盤皆附一份【嫩葉生菜】
            </div>
        `;
    }

    if (item.optionGroups && item.optionGroups.length > 0) {
        item.optionGroups.forEach(group => {
            const isSingleChoice = group.maxSelect === 1;

            html += `
                <div class="option-group-box">
                    <div class="option-group-title">
                        <span>${group.name} <small style="color:var(--gc-text-muted); font-weight:600;">(${group.englishName})</small></span>
                        <span class="option-group-badge ${group.isRequired ? 'badge-required' : 'badge-optional'}">
                            ${group.isRequired ? '必選 1 項' : '限量加購 (可不選)'}
                        </span>
                    </div>
            `;

            (group.options || []).forEach(opt => {
                const isChecked = selectedOptionIds.includes(opt.id);
                const isOptManaged = opt.stockQuantity !== null && opt.stockQuantity !== undefined;
                const isAvailable = isOptionEffectivelyAvailable(opt);

                let optStockBadge = "";
                if (isAvailable && isOptManaged) {
                    if (opt.stockQuantity <= 5) {
                        optStockBadge = `<span style="font-size:10px; color:#dc2626; background:#fef2f2; border:1px solid #fecaca; padding:1px 5px; border-radius:4px; font-weight:700; margin-left:4px;">🔥 僅剩 ${opt.stockQuantity} 份</span>`;
                    } else {
                        optStockBadge = `<span style="font-size:10px; color:#2563eb; background:#eff6ff; border:1px solid #bfdbfe; padding:1px 5px; border-radius:4px; font-weight:700; margin-left:4px;">剩 ${opt.stockQuantity} 份</span>`;
                    }
                }

                html += `
                    <div class="option-item-row ${isChecked ? 'selected' : ''} ${!isAvailable ? 'sold-out' : ''}" 
                         onclick="handleOptionSelection(${group.id}, ${opt.id}, ${isSingleChoice}, ${isAvailable})">
                        <div class="option-item-label">
                            <input type="${isSingleChoice ? 'radio' : 'checkbox'}" 
                                   name="opt_group_${group.id}" 
                                   value="${opt.id}" 
                                   ${isChecked ? 'checked' : ''} 
                                   ${!isAvailable ? 'disabled' : ''} 
                                   style="accent-color: var(--gc-green-primary);"
                                   onclick="event.stopPropagation(); handleOptionSelection(${group.id}, ${opt.id}, ${isSingleChoice}, ${isAvailable});" />
                            <div>
                                <div>${opt.name} <small style="color:var(--gc-text-muted); font-size:11px;">${opt.englishName || ''}</small>${optStockBadge}</div>
                                ${opt.tag ? `<span style="font-size:10px; color:#b45309; background:#fef3c7; padding:1px 5px; border-radius:4px;">${opt.tag}</span>` : ''}
                            </div>
                        </div>
                        <div class="option-item-price">
                            ${!isAvailable ? '<span style="color:#b91c1c;">已售完</span>' : (opt.extraPrice > 0 ? `+NT$ ${opt.extraPrice}` : '+NT$ 0')}
                        </div>
                    </div>
                `;
            });

            html += `</div>`;
        });
    }

    container.innerHTML = html;
}

function handleOptionSelection(groupId, optionId, isSingleChoice, isAvailable) {
    if (!isAvailable) {
        showToast("該配料目前已售完");
        return;
    }

    if (!currentPlateItem) return;
    const group = currentPlateItem.optionGroups.find(g => g.id === groupId);
    if (!group) return;

    if (isSingleChoice) {
        const groupOptionIds = group.options.map(o => o.id);
        selectedOptionIds = selectedOptionIds.filter(id => !groupOptionIds.includes(id));
        selectedOptionIds.push(optionId);
    } else {
        const idx = selectedOptionIds.indexOf(optionId);
        if (idx > -1) {
            selectedOptionIds.splice(idx, 1);
        } else {
            selectedOptionIds.push(optionId);
        }
    }

    renderOptionGroupsInModal(currentPlateItem);
    updateModalPriceCalculation();
}

function adjustModalQty(delta) {
    if (delta > 0 && currentPlateItem) {
        if (currentPlateItem.stockQuantity !== null && currentPlateItem.stockQuantity !== undefined) {
            const inCartTotal = cart.filter(c => c.menuItemId === currentPlateItem.id).reduce((s, c) => s + c.quantity, 0);
            if (currentModalQty + delta + inCartTotal > currentPlateItem.stockQuantity) {
                showToast(`很抱歉！「${currentPlateItem.name}」今日庫存僅剩 ${currentPlateItem.stockQuantity} 份！`);
                return;
            }
        }
        if (currentPlateItem.optionGroups) {
            for (let g of currentPlateItem.optionGroups) {
                for (let o of (g.options || [])) {
                    if (selectedOptionIds.includes(o.id) && o.stockQuantity !== null && o.stockQuantity !== undefined) {
                        const optInCart = getOptionInCartCount(g.name, o.name);
                        if (currentModalQty + delta + optInCart > o.stockQuantity) {
                            showToast(`很抱歉！配料「${o.name}」今日庫存僅剩 ${o.stockQuantity} 份！`);
                            return;
                        }
                    }
                }
            }
        }
    }
    currentModalQty = Math.max(1, currentModalQty + delta);
    const qtyEl = document.getElementById("modalQtyDisplay");
    if (qtyEl) qtyEl.textContent = currentModalQty;
    updateModalPriceCalculation();
}

function updateModalPriceCalculation() {
    if (!currentPlateItem) return;

    let basePrice = currentPlateItem.price;
    let extraPrice = 0;

    if (currentPlateItem.optionGroups) {
        currentPlateItem.optionGroups.forEach(g => {
            (g.options || []).forEach(o => {
                if (selectedOptionIds.includes(o.id)) {
                    extraPrice += o.extraPrice;
                }
            });
        });
    }

    let unitTotal = basePrice + extraPrice;
    let grandTotal = unitTotal * currentModalQty;

    const totalEl = document.getElementById("modalTotalPrice");
    if (totalEl) totalEl.textContent = grandTotal;
}

function confirmAddPlateModal() {
    if (!currentPlateItem) return;

    if (currentPlateItem && currentPlateItem.stockQuantity !== null && currentPlateItem.stockQuantity !== undefined) {
        const inCartTotal = cart.filter(c => c.menuItemId === currentPlateItem.id).reduce((s, c) => s + c.quantity, 0);
        if (inCartTotal + currentModalQty > currentPlateItem.stockQuantity) {
            showToast(`很抱歉！「${currentPlateItem.name}」今日庫存僅剩 ${currentPlateItem.stockQuantity} 份，購物車已有 ${inCartTotal} 份！`);
            return;
        }
    }

    if (currentPlateItem.optionGroups) {
        for (let group of currentPlateItem.optionGroups) {
            if (group.isRequired) {
                const groupOptionIds = group.options.map(o => o.id);
                const hasSelected = selectedOptionIds.some(id => groupOptionIds.includes(id));
                if (!hasSelected) {
                    showToast(`請選擇「${group.name}」`);
                    return;
                }
            }
            for (let o of (group.options || [])) {
                if (selectedOptionIds.includes(o.id)) {
                    if (!isOptionEffectivelyAvailable(o)) {
                        showToast(`很抱歉！配料「${o.name}」今日已售完！`);
                        return;
                    }
                    if (o.stockQuantity !== null && o.stockQuantity !== undefined) {
                        const optInCart = getOptionInCartCount(group.name, o.name);
                        if (optInCart + currentModalQty > o.stockQuantity) {
                            showToast(`很抱歉！配料「${o.name}」今日庫存僅剩 ${o.stockQuantity} 份，購物車已有 ${optInCart} 份！`);
                            return;
                        }
                    }
                }
            }
        }
    }

    const noteEl = document.getElementById("modalItemNote");
    const itemNote = noteEl ? noteEl.value.trim() : "";
    const selectedOptionsDetails = [];
    const summaryList = [];

    if (currentPlateItem.optionGroups) {
        currentPlateItem.optionGroups.forEach(g => {
            (g.options || []).forEach(o => {
                if (selectedOptionIds.includes(o.id)) {
                    selectedOptionsDetails.push({
                        optionGroupId: g.id,
                        optionGroupName: g.name,
                        optionItemId: o.id,
                        optionName: o.name,
                        optionEnglishName: o.englishName,
                        extraPrice: o.extraPrice
                    });
                    summaryList.push(`${g.name}: ${o.name}${o.extraPrice > 0 ? ` (+NT$${o.extraPrice})` : ''}`);
                }
            });
        });
    }

    addToCart({
        menuItemId: currentPlateItem.id,
        name: currentPlateItem.name,
        englishName: currentPlateItem.englishName,
        price: currentPlateItem.price,
        quantity: currentModalQty,
        selectedOptions: selectedOptionsDetails,
        selectedOptionItemIds: [...selectedOptionIds],
        itemNote: itemNote,
        optionsSummary: summaryList.join(" | ")
    });

    closeOptionsModal();
    showToast(`已將「${currentPlateItem.name}」加入購物車`);
}

// 6. Cart Management
function addToCart(newItem) {
    let targetMenuItem = null;
    for (let cat of menuData) {
        let f = (cat.menuItems || []).find(m => m.id === newItem.menuItemId);
        if (f) { targetMenuItem = f; break; }
    }

    if (targetMenuItem && targetMenuItem.stockQuantity !== null && targetMenuItem.stockQuantity !== undefined) {
        const inCartTotal = cart.filter(c => c.menuItemId === newItem.menuItemId).reduce((s, c) => s + c.quantity, 0);
        if (inCartTotal + newItem.quantity > targetMenuItem.stockQuantity) {
            showToast(`很抱歉！「${targetMenuItem.name}」今日庫存僅剩 ${targetMenuItem.stockQuantity} 份，無法再加入！`);
            return;
        }
    }

    for (let so of (newItem.selectedOptions || [])) {
        const optMeta = findOptionMetaByGroupAndName(so.optionGroupName, so.optionName);
        if (optMeta && optMeta.stockQuantity !== null && optMeta.stockQuantity !== undefined) {
            const optInCart = getOptionInCartCount(so.optionGroupName, so.optionName);
            if (optInCart + newItem.quantity > optMeta.stockQuantity) {
                showToast(`很抱歉！配料「${so.optionName}」今日庫存僅剩 ${optMeta.stockQuantity} 份，無法再加入！`);
                return;
            }
        }
    }

    const existingIndex = cart.findIndex(i => 
        i.menuItemId === newItem.menuItemId &&
        i.optionsSummary === newItem.optionsSummary &&
        i.itemNote === newItem.itemNote
    );

    if (existingIndex > -1) {
        cart[existingIndex].quantity += newItem.quantity;
    } else {
        cart.push(newItem);
    }

    saveCartToStorage();
    updateCartUI();
}

function updateCartItemQty(index, delta) {
    if (cart[index]) {
        if (delta > 0) {
            let targetMenuItem = null;
            for (let cat of menuData) {
                let f = (cat.menuItems || []).find(m => m.id === cart[index].menuItemId);
                if (f) { targetMenuItem = f; break; }
            }
            if (targetMenuItem && targetMenuItem.stockQuantity !== null && targetMenuItem.stockQuantity !== undefined) {
                const totalInCart = cart.filter(c => c.menuItemId === cart[index].menuItemId).reduce((s, c) => s + c.quantity, 0);
                if (totalInCart + delta > targetMenuItem.stockQuantity) {
                    showToast(`「${targetMenuItem.name}」今日僅剩 ${targetMenuItem.stockQuantity} 份囉！`);
                    return;
                }
            }
            for (let so of (cart[index].selectedOptions || [])) {
                const optMeta = findOptionMetaByGroupAndName(so.optionGroupName, so.optionName);
                if (optMeta && optMeta.stockQuantity !== null && optMeta.stockQuantity !== undefined) {
                    const optInCart = getOptionInCartCount(so.optionGroupName, so.optionName);
                    if (optInCart + delta > optMeta.stockQuantity) {
                        showToast(`配料「${so.optionName}」今日僅剩 ${optMeta.stockQuantity} 份囉！`);
                        return;
                    }
                }
            }
        }
        cart[index].quantity += delta;
        if (cart[index].quantity <= 0) {
            cart.splice(index, 1);
        }
        saveCartToStorage();
        updateCartUI();
        renderCartModalItems();
    }
}

function removeCartItem(index) {
    if (cart[index]) {
        cart.splice(index, 1);
        saveCartToStorage();
        updateCartUI();
        renderCartModalItems();
    }
}

function clearCart() {
    cart = [];
    saveCartToStorage();
    updateCartUI();
    renderCartModalItems();
}

function saveCartToStorage() {
    localStorage.setItem("gc_cart", JSON.stringify(cart));
}

function loadCartFromStorage() {
    try {
        const stored = localStorage.getItem("gc_cart");
        if (stored) {
            cart = JSON.parse(stored);
            updateCartUI();
        }
    } catch (e) {
        cart = [];
    }
}

function calculateCartTotals() {
    let totalQty = 0;
    let grandTotal = 0;

    cart.forEach(item => {
        totalQty += item.quantity;
        let unitOptionExtra = (item.selectedOptions || []).reduce((sum, o) => sum + o.extraPrice, 0);
        let itemTotal = (item.price + unitOptionExtra) * item.quantity;
        grandTotal += itemTotal;
    });

    return { totalQty, grandTotal };
}

function updateCartUI() {
    const { totalQty, grandTotal } = calculateCartTotals();
    const bottomBar = document.getElementById("bottomCartBar");
    const countBubble = document.getElementById("cartCountBubble");
    const totalDisplay = document.getElementById("cartTotalDisplay");

    if (totalQty > 0) {
        if (bottomBar) bottomBar.classList.add("show");
        if (countBubble) countBubble.textContent = totalQty;
        if (totalDisplay) totalDisplay.textContent = grandTotal;
    } else {
        if (bottomBar) bottomBar.classList.remove("show");
    }
}

function openCartModal() {
    if (cart.length === 0) {
        showToast("購物車目前是空的");
        return;
    }

    const isStoreOpen = storeSettings.IsOpen !== "false" && storeSettings.IsOpen !== false;
    const isLiveOpen = isStoreOpen && (storeSettings.IsLiveOpen === "true" || storeSettings.IsLiveOpen === true);

    const preNotice = document.getElementById("preOrderNoticeBox");
    const dineInBtn = document.getElementById("btnDiningDineIn");

    if (!isLiveOpen) {
        // Outside business hours: show pre-order notice, hide dine-in option
        if (preNotice) preNotice.style.display = "block";
        if (dineInBtn) dineInBtn.style.display = "none";
        setDiningType("Takeout");
    } else {
        // Inside live business hours: normal ordering
        if (preNotice) preNotice.style.display = "none";
        if (dineInBtn) dineInBtn.style.display = "inline-flex";
    }

    loadPickupSlots();
    renderCartModalItems();
    const backdrop = document.getElementById("cartModalBackdrop");
    if (backdrop) backdrop.classList.add("show");
}

function closeCartModal() {
    const backdrop = document.getElementById("cartModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
}

function renderCartModalItems() {
    const list = document.getElementById("cartModalItemsList");
    if (!list) return;

    if (cart.length === 0) {
        list.innerHTML = `<div style="text-align:center; padding:30px; color:var(--gc-text-muted);">購物車是空的</div>`;
        closeCartModal();
        return;
    }

    let html = "";
    let grandTotal = 0;

    cart.forEach((item, index) => {
        let unitOptionExtra = (item.selectedOptions || []).reduce((sum, o) => sum + o.extraPrice, 0);
        let itemTotal = (item.price + unitOptionExtra) * item.quantity;
        grandTotal += itemTotal;

        html += `
            <div class="cart-item-card">
                <div style="flex:1;">
                    <div class="cart-item-name">${item.name}</div>
                    ${item.optionsSummary ? `<div class="cart-item-options">${item.optionsSummary}</div>` : ''}
                    ${item.itemNote ? `<div class="cart-item-note">備註：${item.itemNote}</div>` : ''}
                </div>
                <div style="text-align:right; display:flex; flex-direction:column; justify-content:space-between; align-items:flex-end;">
                    <div class="cart-item-price">NT$ ${itemTotal}</div>
                    <div class="quantity-controller">
                        <button class="btn-qty" onclick="updateCartItemQty(${index}, -1)">-</button>
                        <span class="qty-display">${item.quantity}</span>
                        <button class="btn-qty" onclick="updateCartItemQty(${index}, 1)">+</button>
                    </div>
                </div>
            </div>
        `;
    });

    list.innerHTML = html;
    const subtotalEl = document.getElementById("cartSummarySubtotal");
    if (subtotalEl) subtotalEl.textContent = `NT$ ${grandTotal}`;
    const totalEl = document.getElementById("cartSummaryTotal");
    if (totalEl) totalEl.textContent = `NT$ ${grandTotal}`;
}

function setDiningType(type) {
    const btnTakeout = document.getElementById("btnDiningTakeout");
    const btnDineIn = document.getElementById("btnDiningDineIn");
    const tableGroup = document.getElementById("dineInTableGroup");
    const hiddenInput = document.getElementById("orderDiningType");

    if (type === "Takeout") {
        if (btnTakeout) btnTakeout.classList.add("active");
        if (btnDineIn) btnDineIn.classList.remove("active");
        if (tableGroup) tableGroup.style.display = "none";
        if (hiddenInput) hiddenInput.value = "Takeout";
    } else {
        if (btnDineIn) btnDineIn.classList.add("active");
        if (btnTakeout) btnTakeout.classList.remove("active");
        if (tableGroup) tableGroup.style.display = "block";
        if (hiddenInput) hiddenInput.value = "DineIn";
    }
}

let currentPickupMode = "asap";
let currentSlotData = null;

async function loadPickupSlots() {
    try {
        const preDate = sessionStorage.getItem("gc_selected_pickup_date");
        const url = preDate ? `/api/order/slots?date=${encodeURIComponent(preDate)}` : "/api/order/slots";
        const res = await fetch(url);
        if (!res.ok) return;
        const data = await res.json();
        currentSlotData = data;

        // Slot capacity hint
        const slotCapHint = document.getElementById("slotCapacityHint");
        if (slotCapHint) {
            slotCapHint.textContent = "名額有限，額滿為止";
        }

        // Busy Mode Banner & ASAP estimate
        const busyBanner = document.getElementById("busyModeNotice");
        const asapEst = document.getElementById("asapEstTime");
        const busyMins = data.busyEstimatedMinutes || 45;

        if (data.isBusyMode) {
            if (busyBanner) {
                busyBanner.style.display = "block";
                busyBanner.innerHTML = `🔥 <strong>目前正值出餐高峰期</strong>：慢火現烤約需 <strong>${busyMins} 分鐘</strong>，建議選擇後續預約時段或耐心等候！`;
            }
            if (asapEst) asapEst.textContent = `(約 ${busyMins} 分鐘)`;
        } else {
            if (busyBanner) busyBanner.style.display = "none";
            if (asapEst) asapEst.textContent = `(約 15-20 分鐘)`;
        }

        // Populate Slot Dropdown
        const slotSelect = document.getElementById("pickupSlotSelect");
        if (slotSelect && data.slots) {
            let optionsHtml = `<option value="">-- 請選擇預約取餐時段 --</option>`;
            data.slots.forEach(s => {
                if (s.isPast) {
                    optionsHtml += `<option value="${s.time}" disabled>${s.label} (已過時段)</option>`;
                } else if (s.isFull) {
                    optionsHtml += `<option value="${s.time}" disabled style="color:#94a3b8; font-weight:bold;">${s.label} (已額滿 🈵)</option>`;
                } else {
                    optionsHtml += `<option value="${s.time}">${s.label}</option>`;
                }
            });
            slotSelect.innerHTML = optionsHtml;
        }

        // Live Open handling
        const isLiveOpen = data.isLiveOpen;
        const btnAsap = document.getElementById("btnPickupAsap");
        const pickupHint = document.getElementById("pickupTimeHint");

        if (!isLiveOpen) {
            if (btnAsap) btnAsap.style.display = "none";
            if (pickupHint) pickupHint.style.display = "block";
            setPickupMode("slot");
        } else {
            if (btnAsap) btnAsap.style.display = "block";
            if (pickupHint) pickupHint.style.display = "none";
            if (currentPickupMode !== "slot") {
                setPickupMode("asap");
            }
        }
    } catch (err) {
        console.error("Failed to load pickup slots:", err);
    }
}

function setPickupMode(mode) {
    currentPickupMode = mode;
    const btnAsap = document.getElementById("btnPickupAsap");
    const btnSlot = document.getElementById("btnPickupSlot");
    const slotContainer = document.getElementById("slotSelectContainer");
    const pickupInput = document.getElementById("orderPickupTime");
    const slotSelect = document.getElementById("pickupSlotSelect");

    if (mode === "asap") {
        if (btnAsap) btnAsap.classList.add("active");
        if (btnSlot) btnSlot.classList.remove("active");
        if (slotContainer) slotContainer.style.display = "none";

        const isBusy = currentSlotData && currentSlotData.isBusyMode;
        const mins = currentSlotData?.busyEstimatedMinutes || 45;
        if (pickupInput) {
            pickupInput.value = isBusy ? `儘速製作 (約 ${mins} 分鐘)` : "儘速製作 (約 15-20 分鐘)";
        }
    } else {
        if (btnSlot) btnSlot.classList.add("active");
        if (btnAsap) btnAsap.classList.remove("active");
        if (slotContainer) slotContainer.style.display = "block";

        if (slotSelect && slotSelect.value) {
            onPickupSlotSelect(slotSelect.value);
        } else if (pickupInput) {
            pickupInput.value = "";
        }
    }
}

function onPickupSlotSelect(val) {
    const pickupInput = document.getElementById("orderPickupTime");
    if (!val) {
        if (pickupInput) pickupInput.value = "";
        return;
    }

    const preDate = sessionStorage.getItem("gc_selected_pickup_date");
    const datePrefix = preDate ? `${preDate} ` : "";

    let label = val;
    if (currentSlotData && currentSlotData.slots) {
        const slot = currentSlotData.slots.find(s => s.time === val);
        if (slot) label = slot.label;
    }

    if (pickupInput) {
        pickupInput.value = `${datePrefix}${label} 取餐`;
    }
}

function setPaymentMethod(method) {
    document.querySelectorAll(".btn-payment-option").forEach(b => b.classList.remove("active"));
    const btn = document.querySelector(`.btn-payment-option[data-method="${method}"]`);
    if (btn) btn.classList.add("active");
    const input = document.getElementById("orderPaymentMethod");
    if (input) input.value = method;

    const hintEl = document.getElementById("paymentMethodHint");
    if (hintEl) {
        if (method === "Cash") {
            hintEl.textContent = "到店取餐現場付款或掃碼";
            hintEl.style.color = "#d97706";
        } else if (method === "LinePay") {
            hintEl.textContent = "請先截圖付款，到店出示截圖";
            hintEl.style.color = "#16a34a";
        } else if (method === "BankTransfer") {
            hintEl.textContent = "請先完成轉帳並備註末5碼";
            hintEl.style.color = "#2563eb";
        }
    }
}

function setNeedUtensils(need) {
    const inp = document.getElementById("orderNeedUtensils");
    if (inp) inp.value = need ? "true" : "false";
    const btnNo = document.getElementById("btnUtensilsNo");
    const btnYes = document.getElementById("btnUtensilsYes");
    if (btnNo) btnNo.classList.toggle("active", !need);
    if (btnYes) btnYes.classList.toggle("active", !!need);
}

function setInvoiceMode(mode) {
    const modeInput = document.getElementById("orderInvoiceMode");
    if (modeInput) modeInput.value = mode;

    ["Paper", "Carrier", "TaxId"].forEach(k => {
        const el = document.getElementById("btnInv" + k);
        if (el) el.classList.remove("active");
    });

    const activeBtn = document.getElementById(
        mode === "carrier" ? "btnInvCarrier" : (mode === "taxid" ? "btnInvTaxId" : "btnInvPaper")
    );
    if (activeBtn) activeBtn.classList.add("active");

    const cGrp = document.getElementById("invoiceCarrierGroup");
    const tGrp = document.getElementById("invoiceTaxIdGroup");
    if (cGrp) cGrp.style.display = mode === "carrier" ? "block" : "none";
    if (tGrp) tGrp.style.display = mode === "taxid" ? "block" : "none";

    if (mode === "carrier") {
        const inp = document.getElementById("orderCarrierId");
        const saved = localStorage.getItem("gc_last_carrier");
        if (inp && !inp.value && saved) inp.value = saved;
    }
}

// 7. Checkout & Payment Confirmation
async function submitOrder() {
    if (cart.length === 0) {
        showToast("購物車為空");
        return;
    }

    const name = (document.getElementById("orderCustomerName")?.value || "").trim();
    const phone = (document.getElementById("orderCustomerPhone")?.value || "").trim();
    const diningType = document.getElementById("orderDiningType")?.value || "Takeout";
    const tableNum = (document.getElementById("orderTableNumber")?.value || "").trim();
    const pickupTime = (document.getElementById("orderPickupTime")?.value || "").trim();
    const paymentMethod = document.getElementById("orderPaymentMethod")?.value || "Cash";
    const needUtensils = document.getElementById("orderNeedUtensils")?.value === "true";
    const rawCustomerNote = (document.getElementById("orderCustomerNote")?.value || "").trim();
    const utensilsTag = needUtensils ? "【🍴 需要餐具】" : "【🌱 不需餐具】";
    const customerNote = rawCustomerNote ? `${utensilsTag} ${rawCustomerNote}` : utensilsTag;
    const invoiceMode = document.getElementById("orderInvoiceMode")?.value || "paper";
    let carrierId = null;
    let buyerTaxId = null;
    let buyerTitle = null;

    if (isLiveInvoiceEnabled()) {
        if (invoiceMode === "carrier") {
            let rawCarrier = (document.getElementById("orderCarrierId")?.value || "").trim().toUpperCase().replace(/\s/g, "");
            if (rawCarrier && !rawCarrier.startsWith("/") && rawCarrier.length === 7) rawCarrier = "/" + rawCarrier;
            if (!/^\/[0-9A-Z.\-+]{7}$/.test(rawCarrier)) {
                showToast("手機條碼載具格式錯誤（應為 / 開頭共 8 碼，例如 /ABC+123）");
                document.getElementById("orderCarrierId")?.focus();
                return;
            }
            carrierId = rawCarrier;
            localStorage.setItem("gc_last_carrier", carrierId);
        } else if (invoiceMode === "taxid") {
            const rawTax = (document.getElementById("orderBuyerTaxId")?.value || "").trim();
            if (!/^\d{8}$/.test(rawTax)) {
                showToast("公司統一編號須為 8 碼數字");
                document.getElementById("orderBuyerTaxId")?.focus();
                return;
            }
            buyerTaxId = rawTax;
            buyerTitle = (document.getElementById("orderBuyerTitle")?.value || "").trim() || null;
        }
    }

    if (!name) {
        showToast("請填寫訂購人姓名");
        document.getElementById("orderCustomerName")?.focus();
        return;
    }

    if (!phone || phone.length < 8) {
        showToast("請填寫正確的聯絡電話 (方便取餐通知)");
        document.getElementById("orderCustomerPhone")?.focus();
        return;
    }

    if (diningType === "DineIn" && !tableNum) {
        showToast("內用請輸入桌號");
        document.getElementById("orderTableNumber")?.focus();
        return;
    }

    const isStoreOpen = storeSettings.IsOpen !== "false" && storeSettings.IsOpen !== false;
    const isLiveOpen = isStoreOpen && (storeSettings.IsLiveOpen === "true" || storeSettings.IsLiveOpen === true);

    if (!isStoreOpen) {
        showToast("本店目前公休中，暫停線上點餐服務，敬請見諒！");
        return;
    }

    if (!isLiveOpen) {
        if (diningType === "DineIn") {
            showToast("非現場營業時段僅接受預約外帶取餐，請切換至外帶自取");
            return;
        }
        if (!pickupTime || pickupTime.includes("儘速") || pickupTime.includes("尽速")) {
            showToast("目前非現場營業時段，請選擇預計取餐時段");
            document.getElementById("pickupSlotSelect")?.focus();
            return;
        }
    } else {
        if (currentPickupMode === "slot") {
            const slotVal = document.getElementById("pickupSlotSelect")?.value;
            if (!slotVal || !pickupTime || pickupTime.includes("儘速") || pickupTime.includes("尽速")) {
                showToast("您已切換為指定預約時段，請下拉選擇預計取餐時間");
                document.getElementById("pickupSlotSelect")?.focus();
                return;
            }
        }
    }

    const { grandTotal } = calculateCartTotals();

    pendingOrderPayload = {
        customerName: name,
        customerPhone: phone,
        diningType: diningType,
        tableNumber: diningType === "DineIn" ? tableNum : null,
        pickupTime: pickupTime || "儘速製作",
        paymentMethod: paymentMethod,
        customerNote: customerNote,
        carrierId: carrierId,
        buyerTaxId: buyerTaxId,
        buyerTitle: buyerTitle,
        items: cart.map(item => ({
            menuItemId: item.menuItemId,
            quantity: item.quantity,
            itemNote: item.itemNote,
            selectedOptionItemIds: item.selectedOptionItemIds || (item.selectedOptions || []).map(o => o.optionItemId)
        }))
    };

    // If Cash: submit directly
    if (paymentMethod === "Cash") {
        await executeSubmitOrder(pendingOrderPayload);
        return;
    }

    // If LINE Pay or Bank Transfer: Open Payment Confirmation Modal
    closeCartModal();
    openPaymentModal(paymentMethod, grandTotal);
}

function openPaymentModal(method, amount) {
    document.getElementById("paymentDueAmount").textContent = `NT$ ${amount}`;
    const secLinePay = document.getElementById("paymentSectionLinePay");
    const secBank = document.getElementById("paymentSectionBankTransfer");
    const modalTitle = document.getElementById("paymentModalTitle");

    if (method === "LinePay") {
        modalTitle.textContent = "LINE Pay 掃碼付款";
        secLinePay.style.display = "block";
        secBank.style.display = "none";

        const deepLinkBtn = document.getElementById("btnLinePayDeepLink");
        if (deepLinkBtn) {
            deepLinkBtn.href = storeSettings.LinePayUrl || "line://nv/cameraRoll/single";
        }
    } else if (method === "BankTransfer") {
        modalTitle.textContent = "銀行轉帳付款";
        secLinePay.style.display = "none";
        secBank.style.display = "block";

        if (storeSettings.BankCode && document.getElementById("payBankName")) {
            document.getElementById("payBankName").textContent = storeSettings.BankCode;
        }
        if (storeSettings.BankAccount && document.getElementById("payBankAccount")) {
            document.getElementById("payBankAccount").textContent = storeSettings.BankAccount;
        }
        if (storeSettings.BankAccountName && document.getElementById("payBankAccName")) {
            document.getElementById("payBankAccName").textContent = storeSettings.BankAccountName;
        }
        if (document.getElementById("paymentTransferLast5")) {
            document.getElementById("paymentTransferLast5").value = "";
        }
    }

    const backdrop = document.getElementById("paymentModalBackdrop");
    if (backdrop) backdrop.classList.add("show");
}

function closePaymentModal() {
    const backdrop = document.getElementById("paymentModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
    openCartModal();
}

function copyBankAccount() {
    const acc = document.getElementById("payBankAccount")?.textContent || "129540943647";
    navigator.clipboard.writeText(acc);
    showToast("📋 銀行帳號已複製到剪貼簿！");
}

async function confirmPaymentAndSubmitOrder() {
    if (!pendingOrderPayload) return;

    if (pendingOrderPayload.paymentMethod === "BankTransfer") {
        const last5 = (document.getElementById("paymentTransferLast5")?.value || "").trim();
        if (!last5 || last5.length < 4) {
            showToast("請填寫您的轉帳帳號末 5 碼，以便核對");
            document.getElementById("paymentTransferLast5")?.focus();
            return;
        }
        pendingOrderPayload.transferLast5 = last5;
    }

    const btn = document.getElementById("btnConfirmPaidSubmit");
    if (btn) {
        btn.disabled = true;
        btn.textContent = "⏳ 訂單傳送中...";
    }

    await executeSubmitOrder(pendingOrderPayload);

    if (btn) {
        btn.disabled = false;
        btn.textContent = "✅ 我已完成付款，立即送出訂單";
    }

    const backdrop = document.getElementById("paymentModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
}

async function executeSubmitOrder(payload) {
    try {
        const res = await fetch("/api/order", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        const data = await res.json();
        if (!res.ok) {
            throw new Error(data.message || "建立訂單失敗");
        }

        localStorage.setItem("gc_last_phone", payload.customerPhone);
        saveOrderToHistory(data.orderNumber);

        clearCart();
        closeCartModal();

        showToast("🎉 訂單已成功送出！請點擊綠色按鈕傳送給官方 LINE");
        openOrderTracker(data.orderNumber);

    } catch (err) {
        console.error("Order submission error:", err);
        showToast("❌ 下單失敗: " + err.message);
        alert("❌ 下單失敗: " + err.message);
        loadMenu();
    }
}

// 8. Live Order Tracker
function openOrderTracker(orderNumber) {
    currentTrackingOrderNumber = orderNumber;
    fetchOrderDetails(orderNumber);

    const backdrop = document.getElementById("trackerModalBackdrop");
    if (backdrop) backdrop.classList.add("show");

    if (trackingInterval) clearInterval(trackingInterval);
    trackingInterval = setInterval(() => {
        if (currentTrackingOrderNumber) {
            fetchOrderStatusOnly(currentTrackingOrderNumber);
        }
    }, 4000);
}

function closeOrderTracker() {
    const backdrop = document.getElementById("trackerModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
    if (trackingInterval) clearInterval(trackingInterval);
    currentTrackingOrderNumber = null;
}

async function fetchOrderDetails(orderNumber) {
    try {
        const res = await fetch(`/api/order/${orderNumber}`);
        if (!res.ok) throw new Error("Order not found");
        const order = await res.json();
        renderOrderTrackerData(order);
    } catch (err) {
        console.error(err);
        showToast("查詢訂單失敗");
    }
}

async function fetchOrderStatusOnly(orderNumber) {
    try {
        const res = await fetch(`/api/order/${orderNumber}/status`);
        if (res.ok) {
            const data = await res.json();
            updateTrackerStatusBadge(data.orderStatus);
        }
    } catch (e) {}
}

function renderOrderTrackerData(order) {
    const numEl = document.getElementById("trackerOrderNumber");
    if (numEl) numEl.textContent = order.orderNumber;

    const custEl = document.getElementById("trackerCustomer");
    if (custEl) custEl.textContent = `${order.customerName} (${order.customerPhone})`;

    const dtEl = document.getElementById("trackerDiningType");
    if (dtEl) dtEl.textContent = order.diningType === "DineIn" ? `內用 (桌號: ${order.tableNumber || '未填'})` : "外帶自取";

    const timeEl = document.getElementById("trackerPickupTime");
    if (timeEl) timeEl.textContent = order.pickupTime;

    const payEl = document.getElementById("trackerPaymentMethod");
    if (payEl) {
        let payText = "🔴 現場付款 (到店現場付款或掃碼)";
        if (order.paymentMethod === "LinePay") payText = "🟡 線上先 LINE Pay (取餐請出示付款截圖)";
        if (order.paymentMethod === "BankTransfer") payText = `🏦 銀行轉帳 (待核帳 · 末五碼: ${order.transferLast5 || '已備註'})`;
        payEl.textContent = payText;
    }

    const invRow = document.getElementById("trackerInvoiceRow");
    const invEl = document.getElementById("trackerInvoiceInfo");
    const showTrackerInv = isLiveInvoiceEnabled() || (order.invoiceStatus === "Issued" && !!order.invoiceNumber);
    if (invRow) {
        invRow.style.display = showTrackerInv ? "flex" : "none";
    }
    if (invEl && showTrackerInv) {
        if (order.invoiceStatus === "Issued" && order.invoiceNumber) {
            invEl.textContent = order.carrierId
                ? `✅ 已開立 ${order.invoiceNumber}（已存載具 ${order.carrierId}）`
                : `✅ 已開立紙本發票 ${order.invoiceNumber}`;
        } else if (order.buyerTaxId) {
            invEl.textContent = `🏢 公司統編 ${order.buyerTaxId}（接單/付款時開立）`;
        } else if (order.carrierId) {
            invEl.textContent = `📱 手機載具 ${order.carrierId}（開立後自動存雲端）`;
        } else {
            invEl.textContent = "🧾 紙本發票（隨餐附上）";
        }
    }

    const totalEl = document.getElementById("trackerTotalAmount");
    if (totalEl) totalEl.textContent = `NT$ ${order.totalAmount}`;

    // Format full order slip for LINE Official Account message
    const itemsLines = (order.items || []).map(i => {
        let opt = i.selectedOptionsSummary ? ` (${i.selectedOptionsSummary})` : '';
        let note = i.itemNote ? ` [備註: ${i.itemNote}]` : '';
        return `• ${i.menuItemName} x${i.quantity} ($${i.subTotal})${opt}${note}`;
    }).join('\n');

    const diningText = order.diningType === "DineIn" ? `🍽️ 內用 (桌號: ${order.tableNumber || '現場安排'})` : `🥡 外帶自取`;
    let paymentDesc = order.paymentMethod === "Cash" ? "🔴 現場付款 (到店現場付款或掃碼)" :
                      order.paymentMethod === "LinePay" ? "🟡 線上預先 LINE Pay (取餐請出示付款截圖)" :
                      order.paymentMethod === "BankTransfer" ? `🏦 銀行轉帳 (末5碼: ${order.transferLast5 || '已註明'})` : order.paymentMethod;

    const orderText = `🌽【Golden Corn 線上點餐】\n` +
        `━━━━━━━━━━━━━━\n` +
        `📋 單號：${order.orderNumber}\n` +
        `👤 訂購人：${order.customerName} (${order.customerPhone})\n` +
        `🍽️ 用餐方式：${diningText}\n` +
        `⏰ 預約時間：${order.pickupTime}\n` +
        `💰 總金額：NT$ ${order.totalAmount} (${paymentDesc})\n` +
        `━━━━━━━━━━━━━━\n` +
        `🍖 點餐明細：\n${itemsLines}\n` +
        (order.customerNote ? `━━━━━━━━━━━━━━\n📝 全單備註：${order.customerNote}\n` : '') +
        `━━━━━━━━━━━━━━\n` +
        `主廚您好，我剛剛送出這張訂單，再麻煩您幫忙確認安排製作，謝謝！`;

    const lineOaMessageUrl = `https://line.me/R/oaMessage/@260nqbpr/?${encodeURIComponent(orderText)}`;

    const sendLineBtn = document.getElementById("btnSendOrderToOfficialLine");
    if (sendLineBtn) {
        sendLineBtn.href = lineOaMessageUrl;
    }

    // Update Contact Chef Buttons in Tracker Modal
    const trackerLineBtn = document.getElementById("btnTrackerContactLine");
    if (trackerLineBtn) {
        trackerLineBtn.href = lineOaMessageUrl;
    }
    const trackerIgBtn = document.getElementById("btnTrackerContactIg");
    if (trackerIgBtn) {
        trackerIgBtn.href = storeSettings.IgServiceUrl || "https://www.instagram.com/goldencorn_diner/";
    }
    const trackerPhoneBtn = document.getElementById("btnTrackerContactPhone");
    if (trackerPhoneBtn && storeSettings.Phone) {
        trackerPhoneBtn.href = `tel:${storeSettings.Phone.replace(/[^0-9]/g, '')}`;
    }

    updateTrackerStatusBadge(order.orderStatus);

    const itemsList = document.getElementById("trackerItemsList");
    if (!itemsList) return;

    let html = "";
    (order.items || []).forEach(item => {
        html += `
            <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px dashed var(--gc-border); font-size:13px;">
                <div>
                    <strong>${item.menuItemName}</strong> x${item.quantity}
                    ${item.selectedOptionsSummary ? `<div style="font-size:11px; color:var(--gc-text-muted);">${item.selectedOptionsSummary}</div>` : ''}
                    ${item.itemNote ? `<div style="font-size:11px; color:#b45309;">備註: ${item.itemNote}</div>` : ''}
                </div>
                <div style="font-weight:700; color:var(--gc-text-gold);">NT$ ${item.subTotal}</div>
            </div>
        `;
    });
    itemsList.innerHTML = html;
}

function updateTrackerStatusBadge(status) {
    const badge = document.getElementById("trackerStatusBadge");
    const hint = document.getElementById("trackerStatusHint");
    if (!badge) return;

    badge.className = `tracker-badge ${status}`;
    
    let text = "待確認";
    let hintText = "店家已收到您的訂單，正準備安排製作...";

    if (status === "Preparing") {
        text = "🔥 製作中";
        hintText = "主廚正在為您炭火燻烤製作，請稍候！";
    } else if (status === "Ready") {
        text = "🔔 可取餐";
        hintText = "餐點已備妥，請至櫃檯出示訂單號取餐！";
    } else if (status === "Completed") {
        text = "✨ 已完成";
        hintText = "感謝您的光臨，祝您用餐愉快！";
    } else if (status === "Cancelled") {
        text = "❌ 已取消";
        hintText = "此訂單已取消，如有疑問請聯繫門市人員。";
    }

    badge.textContent = text;
    if (hint) hint.textContent = hintText;

    const steps = ["Pending", "Preparing", "Ready", "Completed"];
    const currentIdx = steps.indexOf(status);

    for (let i = 0; i < 4; i++) {
        const stepEl = document.getElementById(`stepItem_${i}`);
        if (!stepEl) continue;
        stepEl.classList.remove("active", "completed");

        if (i < currentIdx) {
            stepEl.classList.add("completed");
        } else if (i === currentIdx) {
            stepEl.classList.add("active");
        }
    }
}

// 9. History Lookup
function openHistoryModal() {
    const lastPhone = localStorage.getItem("gc_last_phone") || "";
    const phoneInput = document.getElementById("historyPhoneInput");
    if (phoneInput && lastPhone) {
        phoneInput.value = lastPhone;
        searchOrderHistory();
    }
    const backdrop = document.getElementById("historyModalBackdrop");
    if (backdrop) backdrop.classList.add("show");
}

function closeHistoryModal() {
    const backdrop = document.getElementById("historyModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
}

function formatCustomerOrderTime(dateStr) {
    if (!dateStr) return "";
    let d = new Date(dateStr);
    let diffMins = Math.floor((new Date() - d) / 60000);
    if (diffMins < -240) {
        d = new Date(d.getTime() - 8 * 3600 * 1000);
    }
    return d.toLocaleString('zh-TW', { hour12: false });
}

async function searchOrderHistory() {
    const phone = (document.getElementById("historyPhoneInput")?.value || "").trim();
    if (!phone) {
        showToast("請輸入查詢手機號碼");
        return;
    }

    const container = document.getElementById("historyResultList");
    if (!container) return;

    container.innerHTML = `<div style="text-align:center; padding:20px; color:var(--gc-text-muted);">🔍 查詢中...</div>`;

    try {
        const res = await fetch(`/api/order/lookup?phone=${encodeURIComponent(phone)}`);
        const orders = await res.json();

        if (!orders || orders.length === 0) {
            container.innerHTML = `<div style="text-align:center; padding:20px; color:var(--gc-text-muted);">無查到此號碼的歷史訂單</div>`;
            return;
        }

        let html = "";
        orders.forEach(o => {
            html += `
                <div class="cart-item-card" style="cursor:pointer;" onclick="closeHistoryModal(); openOrderTracker('${o.orderNumber}');">
                    <div style="flex:1;">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <strong style="font-size:15px; color:var(--gc-green-primary);">${o.orderNumber}</strong>
                            <span class="tracker-badge ${o.orderStatus}" style="font-size:11px; padding:2px 8px; margin:0;">${o.orderStatus}</span>
                        </div>
                        <div style="font-size:12px; color:var(--gc-text-muted); margin-top:4px;">
                            ${formatCustomerOrderTime(o.createdAt)} · ${o.diningType === 'DineIn' ? '內用' : '外帶'}
                        </div>
                    </div>
                    <div style="text-align:right;">
                        <div class="item-price" style="font-size:16px;">NT$ ${o.totalAmount}</div>
                        <span style="font-size:12px; color:var(--gc-green-light); font-weight:700;">查看進度 ➔</span>
                    </div>
                </div>
            `;
        });

        container.innerHTML = html;
    } catch (err) {
        container.innerHTML = `<div style="text-align:center; padding:20px; color:#b91c1c;">查詢失敗，請重試</div>`;
    }
}

function saveOrderToHistory(orderNumber) {
    try {
        let history = JSON.parse(localStorage.getItem("gc_order_history") || "[]");
        if (!history.includes(orderNumber)) {
            history.unshift(orderNumber);
            localStorage.setItem("gc_order_history", JSON.stringify(history.slice(0, 10)));
        }
    } catch (e) {}
}

function checkUrlForOrderTracking() {
    const urlParams = new URLSearchParams(window.location.search);
    const orderNumber = urlParams.get("order");
    if (orderNumber) {
        openOrderTracker(orderNumber);
    }
    const action = urlParams.get("action");
    if (action === "history") {
        openHistoryModal();
    }
    // Check if a date was selected from the landing calendar
    const preselectedDate = sessionStorage.getItem("gc_selected_pickup_date");
    if (preselectedDate) {
        const pickupInput = document.getElementById("orderPickupTime");
        if (pickupInput && !pickupInput.value) {
            pickupInput.value = `${preselectedDate} 17:30 (預約)`;
        }
    }
}

// 10. UI Helpers
function showToast(msg) {
    const toast = document.getElementById("toastMsg");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    setTimeout(() => {
        toast.classList.remove("show");
    }, 2800);
}

function setupEventListeners() {
    const lastPhone = localStorage.getItem("gc_last_phone");
    if (lastPhone) {
        const phoneInput = document.getElementById("orderCustomerPhone");
        if (phoneInput) phoneInput.value = lastPhone;
    }
}

// 11. Chef Chat Support Modal
function openChefChatModal() {
    const backdrop = document.getElementById("chefChatModalBackdrop");
    if (backdrop) backdrop.classList.add("show");

    const lineBtn = document.getElementById("btnModalLineChat");
    if (lineBtn && storeSettings.LineServiceUrl) {
        lineBtn.href = storeSettings.LineServiceUrl;
    }
    const igBtn = document.getElementById("btnModalIgChat");
    if (igBtn && storeSettings.IgServiceUrl) {
        igBtn.href = storeSettings.IgServiceUrl;
    }
    const phoneBtn = document.getElementById("btnModalPhoneChat");
    if (phoneBtn && storeSettings.Phone) {
        phoneBtn.href = `tel:${storeSettings.Phone.replace(/[^0-9]/g, '')}`;
        phoneBtn.innerHTML = `<span>📞 直接撥打電話 (${storeSettings.Phone})</span>`;
    }
}

function closeChefChatModal() {
    const backdrop = document.getElementById("chefChatModalBackdrop");
    if (backdrop) backdrop.classList.remove("show");
}
