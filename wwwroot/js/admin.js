/**
 * Golden Corn - Admin & Kitchen Management JS (admin.js)
 */

let allOrders = [];
let allKdsOrders = [];
let alertedPendingOrderIds = new Set();
let lastReminderChimeTime = 0;
let isAudioAlertEnabled = true;
let kdsInterval = null;
let currentFilterStatus = "active";
let allMenuItems = [];
let globalAudioCtx = null;
let orderAudioElement = null;

// Generate loud Diner Bell 16-bit PCM WAV in browser memory
function generateBellWavDataUri() {
    try {
        const sampleRate = 44100;
        const duration = 1.3;
        const numSamples = Math.floor(sampleRate * duration);
        const buffer = new ArrayBuffer(44 + numSamples * 2);
        const view = new DataView(buffer);

        function writeString(offset, string) {
            for (let i = 0; i < string.length; i++) {
                view.setUint8(offset + i, string.charCodeAt(i));
            }
        }
        writeString(0, 'RIFF');
        view.setUint32(4, 36 + numSamples * 2, true);
        writeString(8, 'WAVE');
        writeString(12, 'fmt ');
        view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); // PCM
        view.setUint16(22, 1, true); // Mono
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true);
        view.setUint16(32, 2, true);
        view.setUint16(34, 16, true);
        writeString(36, 'data');
        view.setUint32(40, numSamples * 2, true);

        const tones = [
            { freq: 587.33, start: 0.0, dur: 0.25 },
            { freq: 880.00, start: 0.18, dur: 0.32 },
            { freq: 1174.66, start: 0.38, dur: 0.55 },
            { freq: 880.00, start: 0.85, dur: 0.22 },
            { freq: 1174.66, start: 1.02, dur: 0.45 }
        ];

        for (let i = 0; i < numSamples; i++) {
            const t = i / sampleRate;
            let sample = 0;
            tones.forEach(tone => {
                if (t >= tone.start && t < tone.start + tone.dur) {
                    const localT = t - tone.start;
                    const env = Math.exp(-localT * 5.5);
                    sample += Math.sin(2 * Math.PI * tone.freq * localT) * env * 0.5;
                    sample += Math.sin(2 * Math.PI * tone.freq * 2 * localT) * env * 0.18;
                }
            });
            sample = Math.max(-1, Math.min(1, sample));
            view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7FFF, true);
        }

        const blob = new Blob([buffer], { type: 'audio/wav' });
        return URL.createObjectURL(blob);
    } catch (e) {
        console.warn("WAV synthesis failed:", e);
        return "";
    }
}

function initAudioElement() {
    try {
        if (!orderAudioElement) {
            orderAudioElement = document.createElement("audio");
            orderAudioElement.id = "gcOrderBell";
            orderAudioElement.preload = "auto";
            const wavUrl = generateBellWavDataUri();
            if (wavUrl) orderAudioElement.src = wavUrl;
            document.body.appendChild(orderAudioElement);
        }
    } catch (e) {
        console.warn("Audio element init failed:", e);
    }
}

// Initialize
document.addEventListener("DOMContentLoaded", () => {
    initAudioElement();
    checkAdminAuth();
    ['click', 'touchstart', 'keydown'].forEach(evt => {
        document.addEventListener(evt, unlockAudio, { passive: true, once: false });
    });
});

function unlockAudio() {
    try {
        if (!globalAudioCtx) {
            globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (globalAudioCtx && globalAudioCtx.state === "suspended") {
            globalAudioCtx.resume();
        }
        if (orderAudioElement && orderAudioElement.paused && orderAudioElement.src) {
            // Touch play/pause quickly to unlock media playback
            orderAudioElement.play().then(() => {
                orderAudioElement.pause();
                orderAudioElement.currentTime = 0;
            }).catch(() => {});
        }
    } catch (e) {
        console.warn("Audio unlock error:", e);
    }
}

// 0. Security PIN Lock
function checkAdminAuth() {
    const isAuth = sessionStorage.getItem("gc_admin_auth") === "true";
    const lockModal = document.getElementById("adminAuthModalBackdrop");
    
    if (!isAuth) {
        if (lockModal) lockModal.classList.add("show");
        const pinInput = document.getElementById("inputAdminPin");
        if (pinInput) setTimeout(() => pinInput.focus(), 300);
    } else {
        if (lockModal) lockModal.classList.remove("show");
        initAdminApp();
    }
}

async function submitAdminAuth() {
    const pin = (document.getElementById("inputAdminPin").value || "").trim();
    const errorMsg = document.getElementById("authErrorMsg");

    if (!pin) {
        if (errorMsg) {
            errorMsg.textContent = "請輸入 PIN 碼";
            errorMsg.style.display = "block";
        }
        return;
    }

    try {
        const res = await fetch("/api/admin/verify-pin", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pin })
        });

        if (res.ok) {
            sessionStorage.setItem("gc_admin_auth", "true");
            document.getElementById("adminAuthModalBackdrop").classList.remove("show");
            if (errorMsg) errorMsg.style.display = "none";
            showAdminToast("🔓 管理後台解鎖成功！");
            initAdminApp();
        } else {
            if (errorMsg) {
                errorMsg.textContent = "密碼錯誤，請重新輸入";
                errorMsg.style.display = "block";
            }
            document.getElementById("inputAdminPin").value = "";
            document.getElementById("inputAdminPin").focus();
        }
    } catch (e) {
        if (errorMsg) {
            errorMsg.textContent = "連線驗證失敗，請重試";
            errorMsg.style.display = "block";
        }
    }
}

function adminLogout() {
    sessionStorage.removeItem("gc_admin_auth");
    if (kdsInterval) clearInterval(kdsInterval);
    document.getElementById("inputAdminPin").value = "";
    document.getElementById("adminAuthModalBackdrop").classList.add("show");
    showAdminToast("🔒 後台已鎖定");
}

let wakeLockSentinel = null;
async function requestScreenWakeLock() {
    try {
        if ('wakeLock' in navigator) {
            wakeLockSentinel = await navigator.wakeLock.request('screen');
        }
    } catch (err) {
        console.warn("Screen wake lock error:", err);
    }
}

document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
        requestScreenWakeLock();
        unlockAudio();
        loadKdsOrders();
    }
});

function initAdminApp() {
    setupTabNavigation();
    loadKdsOrders();
    loadAdminStats();
    loadAdminMenu();
    loadAdminHomepageSettings();
    loadAdminSettings();
    initCustomerAccessInfo();
    requestScreenWakeLock();

    if (kdsInterval) clearInterval(kdsInterval);
    kdsInterval = setInterval(loadKdsOrders, 3000);
}

function initCustomerAccessInfo() {
    const origin = window.location.origin;
    const urlInput = document.getElementById("customerAccessUrl");
    if (urlInput) {
        urlInput.value = origin + "/";
    }

    const qrCanvas = document.getElementById("qrCanvas");
    if (qrCanvas && window.QRCode) {
        QRCode.toCanvas(qrCanvas, origin + "/", { width: 130, margin: 1 }, function (error) {
            if (error) console.error(error);
        });
    }
}

function copyCustomerUrl() {
    const urlInput = document.getElementById("customerAccessUrl");
    if (urlInput) {
        urlInput.select();
        navigator.clipboard.writeText(urlInput.value);
        showAdminToast("📋 點餐網址已複製到剪貼簿！");
    }
}

// 1. Tab Navigation
function setupTabNavigation() {
    const navButtons = document.querySelectorAll(".nav-link-btn");
    navButtons.forEach(btn => {
        btn.addEventListener("click", () => {
            if (btn.getAttribute("onclick")) return;

            navButtons.forEach(b => b.classList.remove("active"));
            btn.classList.add("active");

            const tabId = btn.getAttribute("data-tab");
            document.querySelectorAll(".tab-pane").forEach(pane => pane.classList.remove("active"));
            const targetPane = document.getElementById(tabId);
            if (targetPane) targetPane.classList.add("active");

            if (tabId === "tabStats") loadAdminStats();
            if (tabId === "tabMenu") loadAdminMenu();
            if (tabId === "tabHomepageCMS") loadAdminHomepageSettings();
            if (tabId === "tabSettings") {
                loadAdminSettings();
                initCustomerAccessInfo();
            }
        });
    });
}

// 2. Audio Alert & Voice Broadcast
function playOrderChime(orderInfo = null) {
    if (!isAudioAlertEnabled) return;

    // Layer 1: HTML5 Audio Element (.wav direct playback)
    try {
        if (!orderAudioElement) {
            initAudioElement();
        }
        if (orderAudioElement) {
            orderAudioElement.currentTime = 0;
            orderAudioElement.play().catch(e => console.warn("HTML5 audio tag play caught:", e));
        }
    } catch (e) {
        console.warn("HTML5 audio playback failed:", e);
    }

    // Layer 2: Web Audio API Synthesizer (Loud Multi-harmonic Diner Bell)
    try {
        if (!globalAudioCtx) {
            globalAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (globalAudioCtx && globalAudioCtx.state === "suspended") {
            globalAudioCtx.resume();
        }

        if (globalAudioCtx && globalAudioCtx.state === "running") {
            const audioCtx = globalAudioCtx;
            function playTone(freq, startTime, duration, vol = 0.85) {
                const osc = audioCtx.createOscillator();
                const gain = audioCtx.createGain();
                osc.type = "sine";
                osc.frequency.setValueAtTime(freq, audioCtx.currentTime + startTime);
                gain.gain.setValueAtTime(vol, audioCtx.currentTime + startTime);
                gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + startTime + duration);
                osc.connect(gain);
                gain.connect(audioCtx.destination);
                osc.start(audioCtx.currentTime + startTime);
                osc.stop(audioCtx.currentTime + startTime + duration);
            }

            // Distinctive 2-round diner order bell chime: Ding - Dong - Ding!
            playTone(587.33, 0.00, 0.25, 0.9); // D5
            playTone(880.00, 0.18, 0.32, 1.0); // A5
            playTone(1174.66, 0.38, 0.55, 1.0); // D6
            // Echo chime
            playTone(880.00, 0.85, 0.25, 0.7);
            playTone(1174.66, 1.05, 0.55, 0.8);
        }
    } catch (e) {
        console.warn("Web Audio chime failed:", e);
    }

    // Layer 3: Chinese Voice Broadcast via Web Speech API
    try {
        if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
            let text = "叮咚！Golden Corn 收到新訂單！";
            if (orderInfo) {
                const typeText = orderInfo.diningType === "DineIn" ? `內用桌號 ${orderInfo.tableNumber || "未填"}` : "外帶自取";
                text = `叮咚！收到新訂單，${typeText}，金額 ${orderInfo.totalAmount} 元`;
            }
            const utterance = new SpeechSynthesisUtterance(text);
            utterance.lang = "zh-TW";
            utterance.rate = 1.05;
            utterance.pitch = 1.1;
            utterance.volume = 1.0;
            window.speechSynthesis.speak(utterance);
        }
    } catch (e) {
        console.warn("Speech synthesis failed:", e);
    }

    // Layer 4: Mobile Device Vibration
    try {
        if ("vibrate" in navigator) {
            navigator.vibrate([300, 150, 300, 150, 400]);
        }
    } catch (e) {}
}

function testOrderAudio() {
    unlockAudio();
    showAdminToast("🔊 正在播放測試鈴聲與語音播報...");
    playOrderChime({ diningType: "Takeout", totalAmount: 380 });
}

function toggleAudioAlert() {
    isAudioAlertEnabled = !isAudioAlertEnabled;
    unlockAudio();
    const btn = document.getElementById("btnAudioToggle");
    if (btn) {
        if (isAudioAlertEnabled) {
            btn.className = "btn-audio-toggle";
            btn.innerHTML = "🔔 提示音：開";
            testOrderAudio();
        } else {
            btn.className = "btn-audio-toggle muted";
            btn.innerHTML = "🔕 提示音：靜音";
        }
    }
}

// 3. KDS Orders Loading & Rendering
async function loadKdsOrders() {
    try {
        // Always fetch active orders to detect any new Pending orders regardless of current tab/filter
        const activeRes = await fetch(`/api/admin/orders?status=active`);
        if (!activeRes.ok) return;

        const activeOrders = await activeRes.json();
        
        // Check for any Pending (unconfirmed) orders
        const pendingOrders = activeOrders.filter(o => o.orderStatus === "Pending");
        const newlyDiscoveredPending = pendingOrders.filter(o => !alertedPendingOrderIds.has(o.id));

        if (newlyDiscoveredPending.length > 0) {
            // Found fresh pending orders!
            newlyDiscoveredPending.forEach(o => alertedPendingOrderIds.add(o.id));
            const latest = newlyDiscoveredPending[0];
            playOrderChime(latest);
            showAdminToast(`🔔 收到 ${newlyDiscoveredPending.length} 筆新訂單！請確認出單`);
            flashAdminTitle(`🚨【新訂單到達！】Golden Corn 管理後台`);
            lastReminderChimeTime = Date.now();
        } else if (pendingOrders.length > 0 && isAudioAlertEnabled) {
            // Unhandled pending orders still waiting after 18 seconds -> repeat chime so chef never misses it!
            const now = Date.now();
            if (now - lastReminderChimeTime > 18000) {
                playOrderChime(pendingOrders[0]);
                lastReminderChimeTime = now;
            }
        }

        // Load filtered orders for display if current filter is not 'active'
        let displayOrders = activeOrders;
        if (currentFilterStatus !== "active") {
            const filterRes = await fetch(`/api/admin/orders?status=${currentFilterStatus}`);
            if (filterRes.ok) {
                displayOrders = await filterRes.json();
            }
        }

        allOrders = displayOrders;
        allKdsOrders = displayOrders;
        renderKdsCards(displayOrders);
        updateKdsBadgeCounts();

    } catch (err) {
        console.error("Failed to load KDS orders:", err);
    }
}

let originalTitle = document.title;
let titleFlashTimer = null;
function flashAdminTitle(newText) {
    if (titleFlashTimer) clearInterval(titleFlashTimer);
    let count = 0;
    titleFlashTimer = setInterval(() => {
        document.title = (count % 2 === 0) ? newText : originalTitle;
        count++;
        if (count > 10) {
            clearInterval(titleFlashTimer);
            document.title = originalTitle;
        }
    }, 800);
}

let selectedKdsDate = "all";

function setKdsFilter(status, btnEl) {
    currentFilterStatus = status;
    selectedKdsDate = "all";
    document.querySelectorAll(".kds-filter-btn").forEach(b => b.classList.remove("active"));
    if (btnEl) btnEl.classList.add("active");
    loadKdsOrders();
}

function setKdsDateFilter(dateKey) {
    selectedKdsDate = dateKey;
    if (allOrders) {
        renderKdsCards(allOrders);
    }
}

// 取得訂單所屬台灣日期資訊
function getOrderDateInfo(order) {
    const d = getOrderRealCreatedAt(order);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const dateKey = `${yyyy}-${mm}-${dd}`;
    const days = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];
    const dayName = days[d.getDay()];

    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const isToday = (dateKey === todayKey);

    const displayLabel = isToday
        ? `🌟 今日 ${mm}/${dd} (${dayName})`
        : `📅 ${yyyy}/${mm}/${dd} (${dayName})`;

    return { dateKey, displayLabel, isToday, rawDate: d };
}

// 取得真實下單時間（自動校正伺服器 UTC 與台灣時區 +8 差異，防止負數時間）
function getOrderRealCreatedAt(order) {
    if (!order || !order.createdAt) return new Date();
    let d = new Date(order.createdAt);
    let diffMins = Math.floor((new Date() - d) / 60000);
    // 若時間被多加了8小時 (例如 -480 分鐘前)，校正回台灣真實時間
    if (diffMins < -240) {
        d = new Date(d.getTime() - 8 * 3600 * 1000);
    }
    return d;
}

function getOrderElapsedMins(order) {
    const d = getOrderRealCreatedAt(order);
    const diff = Math.floor((new Date() - d) / 60000);
    return Math.max(0, diff);
}

function formatOrderTime(order) {
    const d = getOrderRealCreatedAt(order);
    return d.toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
}

// 解析預約取餐時間（用於廚房出單看板按「取餐時間」先後排序）
function getOrderTargetPickupDate(order) {
    if (!order) return new Date();
    const created = getOrderRealCreatedAt(order);
    const pickupStr = (order.pickupTime || "").trim();

    // 1. 儘速製作 / 現場等候 -> 下單時間 + 15 分鐘
    if (!pickupStr || pickupStr.includes("儘速") || pickupStr.includes("尽速") || pickupStr.includes("現場")) {
        return new Date(created.getTime() + 15 * 60000);
    }

    // 2. 擷取 HH:mm 或 4 位數字 (如 18:30, 1830, 19:15)
    let timeMatch = pickupStr.match(/(\d{1,2})[:：](\d{2})/);
    if (!timeMatch) {
        timeMatch = pickupStr.match(/(\d{2})(\d{2})/);
    }

    if (timeMatch) {
        const hours = parseInt(timeMatch[1], 10);
        const mins = parseInt(timeMatch[2], 10);
        const target = new Date(created);

        // 若備註含月/日 (如 11/05 或 11-05)
        const dateMatch = pickupStr.match(/(\d{1,2})[\/\-\.](\d{1,2})/);
        if (dateMatch) {
            target.setMonth(parseInt(dateMatch[1], 10) - 1);
            target.setDate(parseInt(dateMatch[2], 10));
        }

        target.setHours(hours, mins, 0, 0);
        return target;
    }

    // 預設容錯：下單時間 + 20 分鐘
    return new Date(created.getTime() + 20 * 60000);
}

function renderPaymentStatusBadge(order) {
    const isPaid = order.paymentStatus === 'Paid';
    if (isPaid) {
        return `
            <span class="badge-payment-toggle paid" onclick="toggleOrderPaymentStatus(${order.id})" title="點擊可切換為未付款">
                ✅ 已付款
            </span>
        `;
    } else {
        return `
            <span class="badge-payment-toggle unpaid" onclick="toggleOrderPaymentStatus(${order.id})" title="點擊可切換為已付款">
                🔴 未付款 (現場收)
            </span>
        `;
    }
}

async function toggleOrderPaymentStatus(orderId) {
    try {
        const res = await fetch(`/api/admin/orders/${orderId}/toggle-payment`, { method: "POST" });
        if (res.ok) {
            const data = await res.json();
            showAdminToast(`訂單付款狀態已更新為：${data.paymentStatus === 'Paid' ? '✅ 已付款' : '🔴 未付款'}`);
            loadKdsOrders();
        } else {
            showAdminToast("更新付款狀態失敗");
        }
    } catch (e) {
        showAdminToast("連線異常");
    }
}

function renderSingleKdsCard(order) {
    const elapsedMins = getOrderElapsedMins(order);
    const isUrgent = order.orderStatus === "Pending" && elapsedMins > 5;

    // Payment status badge
    let paymentBadgeHtml = `<span style="background:#fee2e2; color:#991b1b; border:1px solid #fecaca; font-size:11.5px; font-weight:900; padding:3px 10px; border-radius:12px; display:inline-flex; align-items:center; gap:4px;">🔴 現場收款 (現金/到店掃碼) · NT$ ${order.totalAmount}</span>`;
    if (order.paymentMethod === "LinePay") {
        paymentBadgeHtml = `<span style="background:#fef3c7; color:#92400e; border:1px solid #fde68a; font-size:11.5px; font-weight:900; padding:3px 10px; border-radius:12px; display:inline-flex; align-items:center; gap:4px;">🟡 線上先 LINE Pay (取餐需核對) · NT$ ${order.totalAmount}</span>`;
    } else if (order.paymentMethod === "BankTransfer") {
        paymentBadgeHtml = `<span style="background:#dbeafe; color:#1e40af; border:1px solid #bfdbfe; font-size:11.5px; font-weight:900; padding:3px 10px; border-radius:12px; display:inline-flex; align-items:center; gap:4px;">🏦 銀行轉帳 (待核帳 · 後5碼: <strong>${order.transferLast5 || '未填'}</strong>) · NT$ ${order.totalAmount}</span>`;
    }

    let cardHtml = `
        <div class="kds-card ${order.orderStatus}" data-id="${order.id}">
            <div class="kds-card-header" style="align-items: flex-start;">
                <div>
                    <span class="kds-order-num">${order.orderNumber}</span>
                    <div style="font-size:11.5px; color:#64748b; margin-top:4px;">
                        下單時間: ${formatOrderTime(order)}
                    </div>
                </div>
                <div style="display:flex; flex-direction:column; align-items:flex-end; gap:5px;">
                    <span class="kds-badge ${order.diningType}">
                        ${order.diningType === 'DineIn' ? `🍽️ 內用 (${order.tableNumber || '未填'})` : '🥡 外帶自取'}
                    </span>
                    <div class="kds-pickup-badge">
                        ⏰ 取餐: <strong>${order.pickupTime || '儘速製作'}</strong>
                    </div>
                    <div>
                        ${renderPaymentStatusBadge(order)}
                    </div>
                </div>
            </div>

            <div class="kds-card-meta">
                <div>👤 <strong>${order.customerName}</strong> (${order.customerPhone})</div>
                <div style="${isUrgent ? 'color:#dc2626; font-weight:800;' : ''}">⏱️ ${elapsedMins} 分鐘前</div>
            </div>

            <div style="padding: 4px 16px 8px;">
                ${paymentBadgeHtml}
                <div>${renderInvoiceBadge(order)}</div>
            </div>

            <div class="kds-items-list">
    `;

    (order.items || []).forEach(item => {
        cardHtml += `
            <div>
                <div class="kds-item-row">
                    <div>
                        <span class="kds-item-qty">${item.quantity}x</span>
                        <span class="kds-item-name">${item.menuItemName}</span>
                    </div>
                    <div style="font-size:13px; font-weight:700; color:var(--admin-muted);">
                        NT$ ${item.subTotal}
                    </div>
                </div>
                ${item.selectedOptionsSummary ? `<div class="kds-item-options">↳ ${item.selectedOptionsSummary}</div>` : ''}
                ${item.itemNote ? `<div class="kds-item-note">💬 備註: ${item.itemNote}</div>` : ''}
            </div>
        `;
    });

    cardHtml += `</div>`;

    if (order.customerNote) {
        const needsUtensils = order.customerNote.includes("需要餐具");
        const noUtensils = order.customerNote.includes("不需餐具");
        const utensilsPill = needsUtensils
            ? `<span style="display:inline-block; background:#fef3c7; color:#b45309; border:1px solid #f59e0b; padding:1px 7px; border-radius:6px; font-weight:800; font-size:12px; margin-right:6px;">🍴 需要餐具</span>`
            : (noUtensils ? `<span style="display:inline-block; background:#ecfdf5; color:#047857; border:1px solid #a7f3d0; padding:1px 7px; border-radius:6px; font-weight:700; font-size:11.5px; margin-right:6px;">🌱 不需餐具</span>` : "");
        const cleanedNote = order.customerNote.replace(/【🍴 需要餐具】\s*|【🌱 不需餐具】\s*/g, "").trim();
        cardHtml += `
            <div class="kds-note-box">
                ${utensilsPill}${cleanedNote ? `<strong>全單備註：</strong>${cleanedNote}` : (!utensilsPill ? `<strong>全單備註：</strong>${order.customerNote}` : '')}
            </div>
        `;
    }

    const showCollectInvBtn = !isAmegoUberEatsOnly() && order.orderStatus !== "Cancelled" && order.invoiceStatus !== "Issued";
    cardHtml += `
            <div class="kds-card-footer">
                <div class="kds-total-text">NT$ ${order.totalAmount}</div>
                <div class="kds-btn-group">
                    <button class="btn-kds-action print" title="列印小票/發票" onclick="openReceiptModal(${order.id})">🖨️</button>
                    ${showCollectInvBtn ? `<button class="btn-kds-action" style="background:#059669; color:#fff;" title="現場收款並開立電子發票（支援鏡頭掃載具）" onclick="openCollectInvoiceModal(${order.id})">💵 收款開發票</button>` : ''}
                    ${renderKdsActionButtons(order)}
                </div>
            </div>
        </div>
    `;

    return cardHtml;
}

function renderKdsCards(orders) {
    const grid = document.getElementById("kdsGrid");
    if (!grid) return;

    const dateToolbar = document.getElementById("kdsDateFilterToolbar");
    const pillContainer = document.getElementById("kdsDatePillContainer");

    if (orders.length === 0) {
        if (dateToolbar) dateToolbar.style.display = "none";
        grid.innerHTML = `
            <div style="grid-column: 1 / -1; text-align: center; padding: 60px 0; color: var(--admin-muted);">
                <div style="font-size: 36px; margin-bottom: 8px;">📋</div>
                <div style="font-size: 16px; font-weight: 700;">目前沒有${getFilterStatusName(currentFilterStatus)}的訂單</div>
                <div style="font-size: 13px; margin-top: 4px;">新訂單送達時將自動更新並響起提示音</div>
            </div>
        `;
        return;
    }

    // 若為「今日已完成」或「全部紀錄」，啟用日期分組與日期快選工具列
    const isCompletedOrAll = (currentFilterStatus === "Completed" || currentFilterStatus === "all");

    if (isCompletedOrAll) {
        // 依據台灣日期分組
        const groupMap = new Map();
        orders.forEach(order => {
            const dateInfo = getOrderDateInfo(order);
            if (!groupMap.has(dateInfo.dateKey)) {
                groupMap.set(dateInfo.dateKey, {
                    dateKey: dateInfo.dateKey,
                    displayLabel: dateInfo.displayLabel,
                    isToday: dateInfo.isToday,
                    orders: [],
                    totalAmount: 0
                });
            }
            const grp = groupMap.get(dateInfo.dateKey);
            grp.orders.push(order);
            grp.totalAmount += order.totalAmount;
        });

        // 日期由新到舊排序
        const sortedGroups = Array.from(groupMap.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey));

        // 渲染日期篩選按鈕 (Pills)
        if (dateToolbar && pillContainer) {
            dateToolbar.style.display = "flex";
            let pillsHtml = `
                <button class="kds-date-pill ${selectedKdsDate === 'all' ? 'active' : ''}" onclick="setKdsDateFilter('all')">
                    全部日期 (${orders.length})
                </button>
            `;
            sortedGroups.forEach(g => {
                pillsHtml += `
                    <button class="kds-date-pill ${g.isToday ? 'today-pill' : ''} ${selectedKdsDate === g.dateKey ? 'active' : ''}" onclick="setKdsDateFilter('${g.dateKey}')">
                        ${g.displayLabel} (${g.orders.length})
                    </button>
                `;
            });
            pillContainer.innerHTML = pillsHtml;
        }

        // 決定要渲染的群組
        const groupsToRender = (selectedKdsDate === "all")
            ? sortedGroups
            : sortedGroups.filter(g => g.dateKey === selectedKdsDate);

        if (groupsToRender.length === 0) {
            grid.innerHTML = `
                <div style="grid-column: 1 / -1; text-align: center; padding: 50px 0; color: var(--admin-muted);">
                    <div style="font-size: 28px; margin-bottom: 8px;">📅</div>
                    <div style="font-size: 15px; font-weight: 700;">該日期沒有相關訂單</div>
                </div>
            `;
            return;
        }

        let html = "";
        groupsToRender.forEach(grp => {
            // 每個日期內依下單/完成倒序排列
            grp.orders.sort((a, b) => b.id - a.id);

            html += `
                <div class="kds-date-group-card ${grp.isToday ? 'today' : ''}">
                    <div class="kds-date-group-header">
                        <div class="kds-date-title-block">
                            <span class="kds-date-group-badge ${grp.isToday ? 'today' : ''}">
                                ${grp.isToday ? '🌟 今日完成' : '📁 歷史完成紀錄'}
                            </span>
                            <span class="kds-date-group-text">${grp.displayLabel}</span>
                            <span class="kds-date-group-count">共 ${grp.orders.length} 筆已完成訂單</span>
                        </div>
                        <div class="kds-date-group-subtotal">
                            當日營業額小計：<strong>NT$ ${grp.totalAmount.toLocaleString()}</strong>
                        </div>
                    </div>
                    <div class="kds-cards-subgrid">
                        ${grp.orders.map(o => renderSingleKdsCard(o)).join("")}
                    </div>
                </div>
            `;
        });

        grid.innerHTML = html;

    } else {
        // 進行中的訂單（全部進行中 / Pending / Preparing / Ready）
        if (dateToolbar) dateToolbar.style.display = "none";

        // 依據預約取餐時間先後排定順序
        let displayOrders = [...orders];
        displayOrders.sort((a, b) => {
            const timeA = getOrderTargetPickupDate(a).getTime();
            const timeB = getOrderTargetPickupDate(b).getTime();
            if (timeA !== timeB) return timeA - timeB;
            return a.id - b.id;
        });

        grid.innerHTML = displayOrders.map(o => renderSingleKdsCard(o)).join("");
    }
}

function renderKdsActionButtons(order) {
    if (order.orderStatus === "Pending") {
        return `
            <button class="btn-kds-action start" onclick="updateOrderStatus(${order.id}, 'Preparing')">接單製作 ➔</button>
            <button class="btn-kds-action cancel" onclick="updateOrderStatus(${order.id}, 'Cancelled')">拒單</button>
        `;
    } else if (order.orderStatus === "Preparing") {
        return `
            <button class="btn-kds-action ready" onclick="handleNotifyPickup(${order.id})">通知取餐 ➔</button>
        `;
    } else if (order.orderStatus === "Ready") {
        return `
            <button class="btn-kds-action ready" style="background:#06C755; color:#fff;" onclick="openLineNotifyModal(${order.id})">📲 LINE 顧客取餐</button>
            <button class="btn-kds-action complete" onclick="updateOrderStatus(${order.id}, 'Completed')">完成訂單 ✓</button>
        `;
    } else {
        return `
            <span style="font-size:12px; font-weight:700; color:var(--admin-muted);">${order.orderStatus}</span>
        `;
    }
}

let currentNotifyOrder = null;

async function handleNotifyPickup(orderId) {
    try {
        await updateOrderStatus(orderId, 'Ready');
    } catch (err) {
        console.error("更新訂單為 Ready 狀態失敗:", err);
    }
    openLineNotifyModal(orderId);
}

function openLineNotifyModal(orderId) {
    const list = (typeof allOrders !== "undefined" && Array.isArray(allOrders) && allOrders.length > 0) 
        ? allOrders 
        : (typeof allKdsOrders !== "undefined" && Array.isArray(allKdsOrders) ? allKdsOrders : []);
    const order = list.find(o => o.id === orderId);
    if (!order) return;
    currentNotifyOrder = order;

    const infoBox = document.getElementById("lineNotifyOrderInfo");
    const diningText = order.diningType === "DineIn" ? `🍽️ 內用 (桌號: ${order.tableNumber || '現場安排'})` : `🥡 外帶自取`;
    
    if (infoBox) {
        infoBox.innerHTML = `
            <div><strong>📋 訂單編號：</strong>#${order.orderNumber}</div>
            <div><strong>👤 顧客姓名：</strong>${order.customerName} (${order.customerPhone})</div>
            <div><strong>🍽️ 用餐方式：</strong>${diningText}</div>
            <div><strong>⏰ 預約取餐：</strong>${order.pickupTime || '現場取餐'}</div>
            <div><strong>💰 訂單金額：</strong>NT$ ${order.totalAmount} (${order.paymentStatus === 'Paid' ? '已付款' : '未付款'})</div>
        `;
    }

    const pickupText = `【Golden Corn 慢靈魂 取餐通知】\n` +
        `${order.customerName} 您好！您的餐點（單號：${order.orderNumber}）已經製作完成、熱騰騰出爐囉！🎉\n` +
        `請憑此訊息或單號前往門市取餐，感謝您的耐心等候！\n` +
        `📍 門市地址：高雄市楠梓區金富街85-1號\n` +
        `📞 門市電話：0910-237-105`;

    const lineBtn = document.getElementById("btnOpenLineChat");
    if (lineBtn) {
        lineBtn.href = `https://line.me/R/oaMessage/@260nqbpr/?${encodeURIComponent(pickupText)}`;
    }

    const callBtn = document.getElementById("btnCallCustomer");
    if (callBtn) {
        callBtn.href = `tel:${order.customerPhone ? order.customerPhone.replace(/[^0-9]/g, '') : ''}`;
    }

    const modal = document.getElementById("lineNotifyModalBackdrop");
    if (modal) modal.classList.add("show");
}

function closeLineNotifyModal() {
    const modal = document.getElementById("lineNotifyModalBackdrop");
    if (modal) modal.classList.remove("show");
}

function copyPickupMessageToClipboard() {
    if (!currentNotifyOrder) return;
    const order = currentNotifyOrder;
    const pickupText = `【Golden Corn 慢靈魂 取餐通知】\n` +
        `${order.customerName} 您好！您的餐點（單號：${order.orderNumber}）已經製作完成、熱騰騰出爐囉！🎉\n` +
        `請憑此訊息或單號前往門市取餐，感謝您的耐心等候！\n` +
        `📍 門市地址：高雄市楠梓區金富街85-1號\n` +
        `📞 門市電話：0910-237-105`;

    navigator.clipboard.writeText(pickupText).then(() => {
        showAdminToast("📋 已複製取餐通知內容！可直接至 LINE 貼上發送給客人");
    }).catch(err => {
        showAdminToast("複製失敗，請手動複製");
    });
}

async function updateOrderStatus(orderId, nextStatus) {
    try {
        const res = await fetch(`/api/admin/orders/${orderId}/status`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: nextStatus })
        });

        if (res.ok) {
            const data = await res.json().catch(() => ({}));
            if (nextStatus === "Ready") {
                showAdminToast("🔔 訂單狀態已更新為【可取餐】，已連動發送 LINE 官方取餐通知！");
            } else if (nextStatus === "Preparing") {
                if (data.printMode === "detail_only" && data.invoice?.success) {
                    showAdminToast(`✅ 已接單！發票 ${formatInvNum(data.invoice.invoiceNumber)} 已存載具，僅列印銷貨明細`);
                    await openReceiptModal(orderId, "detail_only", true);
                } else if (data.printMode === "invoice_and_detail" && data.invoice?.success) {
                    showAdminToast(`✅ 已接單！已開立發票 ${formatInvNum(data.invoice.invoiceNumber)}，列印發票＋銷貨明細`);
                    await openReceiptModal(orderId, "invoice_and_detail", true);
                } else if (data.invoice && !data.invoice.success) {
                    showAdminToast(`⚠️ 已接單，但光貿開票失敗：${data.invoice.message}`);
                    await openReceiptModal(orderId, "detail_only", false);
                } else {
                    showAdminToast("🍳 已接單製作！為您開啟廚房出餐明細");
                    await openReceiptModal(orderId, "detail_only", true);
                }
            } else {
                showAdminToast(`訂單狀態已更新為：${getStatusName(nextStatus)}`);
            }
            loadKdsOrders();
            loadAdminStats();
        } else {
            showAdminToast("更新狀態失敗");
        }
    } catch (err) {
        console.error(err);
        showAdminToast("更新失敗");
    }
}

async function updateKdsBadgeCounts() {
    try {
        const res = await fetch("/api/admin/stats");
        if (res.ok) {
            const stats = await res.json();
            const badge = document.getElementById("activeOrdersBadge");
            if (badge) {
                const totalActive = (stats.pendingOrdersCount || 0) + (stats.preparingOrdersCount || 0) + (stats.readyOrdersCount || 0);
                badge.textContent = totalActive;
            }
        }
    } catch (e) {}
}

function getFilterStatusName(st) {
    if (st === "active") return "進行中";
    if (st === "Pending") return "待確認";
    if (st === "Preparing") return "製作中";
    if (st === "Ready") return "待取餐";
    if (st === "Completed") return "已完成";
    return "";
}

function getStatusName(st) {
    if (st === "Pending") return "待確認";
    if (st === "Preparing") return "製作中";
    if (st === "Ready") return "可取餐";
    if (st === "Completed") return "已完成";
    if (st === "Cancelled") return "已取消";
    return st;
}

let adminStoreSettings = {};
function isAmegoUberEatsOnly() {
    return adminStoreSettings.AmegoUberEatsOnly !== "false";
}

function renderInvoiceBadge(order) {
    if (isAmegoUberEatsOnly() && order.invoiceStatus !== "Issued") {
        return "";
    }
    if (order.invoiceStatus === "Issued" && order.invoiceNumber) {
        const fmtInv = formatInvNum(order.invoiceNumber);
        const carrierDesc = order.carrierId
            ? `已存載具 ${order.carrierId}`
            : (order.buyerTaxId ? `統編 ${order.buyerTaxId}` : "紙本證明聯");
        return `<span style="display:inline-block; background:#dcfce7; color:#166534; border:1px solid #86efac; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:800; margin-top:4px;">✅ 已開發票 ${fmtInv} (${carrierDesc})</span>`;
    }
    if (order.invoiceStatus === "Voided" && order.invoiceNumber) {
        return `<span style="display:inline-block; background:#f1f5f9; color:#64748b; border:1px solid #cbd5e1; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:700; margin-top:4px;">⛔ 發票已作廢 (${formatInvNum(order.invoiceNumber)})</span>`;
    }
    if (order.invoiceStatus === "Failed") {
        return `<span style="display:inline-block; background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:700; margin-top:4px;">⚠️ 開票失敗：${order.invoiceError || "請檢查光貿設定"}</span>`;
    }
    if (order.buyerTaxId) {
        return `<span style="display:inline-block; background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:700; margin-top:4px;">🏢 公司統編 ${order.buyerTaxId}（開立印紙本）</span>`;
    }
    if (order.carrierId) {
        return `<span style="display:inline-block; background:#ecfeff; color:#0e7490; border:1px solid #a5f3fc; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:700; margin-top:4px;">📱 載具 ${order.carrierId}（開立僅出明細）</span>`;
    }
    return `<span style="display:inline-block; background:#fffbeb; color:#92400e; border:1px solid #fde68a; border-radius:6px; padding:2px 8px; font-size:11.5px; font-weight:700; margin-top:4px;">🧾 紙本發票（無載具）</span>`;
}

// 4. Thermal Receipt & Taiwan MOF E-Invoice Print Modal
let currentReceiptMeta = { orderId: null, invoiceNumber: null };

function formatInvNum(inv) {
    if (!inv) return "";
    const s = String(inv).replace("-", "").trim();
    return s.length === 10 ? `${s.slice(0, 2)}-${s.slice(2)}` : s;
}

function parseTaiwanDate(raw) {
    if (!raw) return new Date();
    const s = String(raw).trim();
    let d = new Date(s);
    if (isNaN(d)) return new Date();
    // 後端 TaiwanTimeHelper.Now 已是台灣時間卻帶 Z，會導致瀏覽器多加 8 小時
    if (s.endsWith("Z")) {
        const diffMins = Math.floor((new Date() - d) / 60000);
        if (diffMins < -240) {
            d = new Date(d.getTime() - 8 * 3600 * 1000);
        }
    }
    return d;
}

function getTaiwanRocPeriod(dateObj) {
    const d = dateObj instanceof Date && !isNaN(dateObj) ? dateObj : new Date();
    const rocYear = d.getFullYear() - 1911;
    const m = d.getMonth() + 1;
    const startM = m % 2 === 0 ? m - 1 : m;
    const endM = startM + 1;
    return `${rocYear}年${String(startM).padStart(2, "0")}-${String(endM).padStart(2, "0")}月`;
}

function formatDateTimeYmdHms(dateObj) {
    const d = dateObj instanceof Date && !isNaN(dateObj) ? dateObj : new Date();
    const pad = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function openReceiptModal(orderId, forcedPrintMode = null, autoPrint = false) {
    try {
        const res = await fetch(`/api/admin/orders/${orderId}/receipt`);
        if (!res.ok) throw new Error("Failed to load receipt");
        const data = await res.json();
        await renderReceiptView(data, forcedPrintMode);
        document.getElementById("receiptModalBackdrop").classList.add("show");
        if (autoPrint) {
            setTimeout(() => { window.print(); }, 350);
        }
    } catch (e) {
        console.error(e);
        showAdminToast("載入出單與發票預覽失敗");
    }
}

function closeReceiptModal() {
    document.getElementById("receiptModalBackdrop").classList.remove("show");
}

async function renderReceiptView(data, forcedPrintMode = null) {
    const o = data.order;
    const container = document.getElementById("thermalReceiptContent");
    const banner = document.getElementById("receiptModeBanner");
    const voidBtn = document.getElementById("btnVoidCurrentInvoice");
    if (!container) return;

    const isIssued = o.invoiceStatus === "Issued" && !!o.invoiceNumber;
    const hasCarrierOnly = !!o.carrierId && !o.buyerTaxId;

    // 決定是否印出上半部「財政部電子發票證明聯」
    // 情境 1：有載具且無統編 -> 只出銷貨明細！
    // 情境 2：無載具或有統編 -> 出電子發票證明聯 + 銷貨明細！
    const showInvoiceProof = isIssued && (
        forcedPrintMode === "invoice_and_detail"
            ? true
            : (forcedPrintMode === "detail_only" ? false : !hasCarrierOnly)
    );

    currentReceiptMeta = {
        orderId: o.id,
        invoiceNumber: isIssued ? o.invoiceNumber : null
    };

    if (voidBtn) {
        voidBtn.style.display = isIssued ? "inline-flex" : "none";
    }

    if (banner) {
        banner.style.display = "block";
        if (showInvoiceProof) {
            banner.style.background = "#dcfce7";
            banner.style.color = "#166534";
            banner.textContent = `🧾 列印模式：電子發票證明聯 (${formatInvNum(o.invoiceNumber)}) ＋ 銷貨明細單`;
        } else if (isIssued && hasCarrierOnly) {
            banner.style.background = "#ecfeff";
            banner.style.color = "#0e7490";
            banner.textContent = `📱 列印模式：僅出「銷貨明細單」（發票 ${formatInvNum(o.invoiceNumber)} 已存載具 ${o.carrierId}）`;
        } else {
            banner.style.background = "#fef3c7";
            banner.style.color = "#92400e";
            banner.textContent = `🍳 列印模式：廚房出餐明細（尚未開立電子發票）`;
        }
    }

    let proofHtml = "";
    if (showInvoiceProof) {
        const issuedDate = parseTaiwanDate(o.invoiceIssuedAt);
        proofHtml = `
            <div class="mof-invoice-proof">
                <div class="mof-seller-name">${data.sellerName || "微倫米有限公司"}</div>
                <div class="mof-title">電子發票證明聯</div>
                <div class="mof-period">${getTaiwanRocPeriod(issuedDate)}</div>
                <div class="mof-inv-number">${formatInvNum(o.invoiceNumber)}</div>
                <div class="mof-meta-grid">
                    <div>${formatDateTimeYmdHms(issuedDate)}</div>
                    <div class="mof-meta-row">
                        <span>隨機碼 ${o.invoiceRandomNumber || "----"}</span>
                        <span>總計 ${Math.round(o.totalAmount)}</span>
                    </div>
                    <div class="mof-meta-row">
                        <span>賣方 ${data.sellerTaxId || "62053728"}</span>
                        ${o.buyerTaxId ? `<span>買方 ${o.buyerTaxId}</span>` : ""}
                    </div>
                </div>
                <div class="mof-barcode-wrap">
                    <svg id="mofBarcodeSvg"></svg>
                </div>
                <div class="mof-qr-row">
                    <div id="mofQrLeft" class="mof-qr-box"></div>
                    <div id="mofQrRight" class="mof-qr-box"></div>
                </div>
            </div>
        `;
    }

    let itemsHtml = "";
    (o.items || []).forEach(item => {
        itemsHtml += `
            <div class="receipt-row" style="font-weight:700;">
                <span>${item.menuItemName} x${item.quantity}</span>
                <span>$${item.subTotal}</span>
            </div>
            ${item.selectedOptionsSummary ? `<div style="font-size:11px; color:#222; padding-left:6px;">↳ ${item.selectedOptionsSummary}</div>` : ''}
            ${item.itemNote ? `<div style="font-size:11px; color:#000; font-weight:700; padding-left:6px;">(備註: ${item.itemNote})</div>` : ''}
        `;
    });

    let payStr = "現場收款 (現金)";
    if (o.paymentMethod === "LinePay") payStr = "LINE Pay";
    if (o.paymentMethod === "UberEats") payStr = "Uber Eats";
    if (o.paymentMethod === "BankTransfer") payStr = `銀行轉帳(末5碼:${o.transferLast5 || '-'})`;

    let invNoteHtml = "";
    if (isIssued) {
        invNoteHtml = hasCarrierOnly
            ? `<div style="margin-top:6px; padding:4px; border:1px solid #000; font-size:11px; font-weight:800; text-align:center;">✅ 電子發票已存載具 ${o.carrierId}<br>發票號碼：${formatInvNum(o.invoiceNumber)}</div>`
            : `<div style="margin-top:4px; font-size:11px;">發票號碼：${formatInvNum(o.invoiceNumber)}${o.buyerTaxId ? ` / 統編：${o.buyerTaxId}` : ''}</div>`;
    }

    container.innerHTML = `
        ${proofHtml}
        <div class="mof-detail-section">
            <div class="receipt-header">
                <div class="receipt-store-title" style="font-size:13.5px; white-space:nowrap;">${data.storeName || 'GOLDEN CORN'} 銷貨明細</div>
                <div style="font-size:11px;">賣方統編: ${data.sellerTaxId || '62053728'} · 電話: ${data.phone || '0910-237-105'}</div>
                <div class="receipt-divider"></div>
                <div style="font-size:15px; font-weight:900;">【 ${o.diningType === 'DineIn' ? `內用 桌號 ${o.tableNumber || ''}` : '外帶自取'} 】</div>
                <div style="font-size:12px; font-weight:800; margin-top:2px;">單號: ${o.orderNumber}</div>
            </div>

            <div style="font-size:11.5px; margin-bottom:6px; line-height:1.45;">
                <div>時間: ${getOrderRealCreatedAt(o).toLocaleString('zh-TW', { hour12: false })}</div>
                <div>顧客: <strong>${o.customerName}</strong> (${o.customerPhone})</div>
                <div>取餐: <strong>${o.pickupTime}</strong></div>
                <div>付款: <strong>${o.paymentStatus === 'Paid' ? '已付款' : '未付款'}</strong> (${payStr})</div>
                ${o.customerNote ? `<div style="font-weight:900; border:1px dashed #000; padding:2px 4px; margin-top:3px;">備註: ${o.customerNote}</div>` : ''}
            </div>

            <div class="receipt-divider"></div>
            <div style="margin-bottom:6px; font-size:12px;">
                ${itemsHtml}
            </div>
            <div class="receipt-divider"></div>

            <div class="receipt-row bold" style="font-size:14px;">
                <span>總計 (含稅)</span>
                <span>NT$ ${Math.round(o.totalAmount)}</span>
            </div>
            ${invNoteHtml}

            <div class="receipt-footer">
                <div style="font-weight:700; margin-bottom:4px;">掃碼線上預約點餐 · 免現場久候</div>
                <div id="detailStoreQr" class="detail-store-qr"></div>
                <div style="margin-top:3px; font-size:10px;">Golden Corn 慢靈魂製造所 · 現點現做</div>
            </div>
        </div>
    `;

    await renderReceiptBarcodesAndQrs(showInvoiceProof ? {
        barcode: o.invoiceBarcode,
        qrLeft: o.invoiceQrLeft,
        qrRight: o.invoiceQrRight
    } : null);
}

function renderQrSvgInto(elementId, text, ecLevel = "L") {
    const el = document.getElementById(elementId);
    if (!el || !text || typeof qrcode === "undefined") return;
    try {
        if (qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs["UTF-8"]) {
            qrcode.stringToBytes = qrcode.stringToBytesFuncs["UTF-8"];
        }
        const qr = qrcode(0, ecLevel);
        qr.addData(String(text), "Byte");
        qr.make();
        el.innerHTML = qr.createSvgTag({ scalable: true, margin: 0 });
    } catch (err) {
        console.error(`QR render error (${elementId}):`, err);
    }
}

async function renderReceiptBarcodesAndQrs(invCodes) {
    if (invCodes && invCodes.barcode && typeof JsBarcode !== "undefined") {
        try {
            JsBarcode("#mofBarcodeSvg", invCodes.barcode, {
                format: "CODE39",
                width: 1.1,
                height: 34,
                displayValue: false,
                margin: 0
            });
        } catch (err) {
            console.error("JsBarcode error:", err);
        }
    }

    if (invCodes && invCodes.qrLeft) {
        renderQrSvgInto("mofQrLeft", invCodes.qrLeft, "L");
    }
    if (invCodes && invCodes.qrRight) {
        renderQrSvgInto("mofQrRight", invCodes.qrRight, "L");
    }
    renderQrSvgInto("detailStoreQr", window.location.origin + "/menu.html", "M");
}

function printCurrentReceipt() {
    window.print();
}

async function voidCurrentReceiptInvoice() {
    if (!currentReceiptMeta.invoiceNumber) return;
    const invDisplay = formatInvNum(currentReceiptMeta.invoiceNumber);
    if (!confirm(`確定要向光貿作廢電子發票 ${invDisplay} 嗎？作廢後無法復原！`)) return;

    try {
        const res = await fetch("/api/admin/invoice/void", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                orderId: currentReceiptMeta.orderId,
                invoiceNumber: currentReceiptMeta.invoiceNumber,
                reason: "門市操作作廢"
            })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            showAdminToast(`✅ ${data.message}`);
            closeReceiptModal();
            loadKdsOrders();
        } else {
            showAdminToast(`❌ 作廢失敗：${data.message || "請稍後再試"}`);
        }
    } catch (e) {
        showAdminToast("❌ 連線失敗，無法作廢發票");
    }
}

// 4.1 情境 3：現場收款並開立發票（含瀏覽器鏡頭掃描客人手機載具，免掃描槍！）
let activeHtml5Scanner = null;
let activeScannerRegionId = null;

async function stopCarrierCameraScanner() {
    if (activeHtml5Scanner) {
        try {
            await activeHtml5Scanner.stop();
            activeHtml5Scanner.clear();
        } catch (e) {}
        activeHtml5Scanner = null;
    }
    if (activeScannerRegionId) {
        const el = document.getElementById(activeScannerRegionId);
        if (el) {
            el.style.display = "none";
            el.innerHTML = "";
        }
        activeScannerRegionId = null;
    }
}

async function toggleCarrierCameraScanner(targetInputId, regionId) {
    if (activeHtml5Scanner && activeScannerRegionId === regionId) {
        await stopCarrierCameraScanner();
        return;
    }
    await stopCarrierCameraScanner();

    if (typeof Html5Qrcode === "undefined") {
        showAdminToast("❌ 鏡頭掃描套件尚未載入，請直接手動輸入 / 開頭 8 碼載具");
        return;
    }

    const regionEl = document.getElementById(regionId);
    if (!regionEl) return;

    // 建立內層鏡頭容器 + 水平對準線 + 提示文字（避免覆蓋清除問題）
    const innerId = `${regionId}_cam`;
    const statusId = `${regionId}_status`;
    regionEl.innerHTML = `
        <div style="position:relative; background:#000;">
            <div id="${innerId}" style="width:100%;"></div>
            <div style="pointer-events:none; position:absolute; left:8%; right:8%; top:50%; height:2px; background:rgba(239,68,68,0.85); box-shadow:0 0 6px rgba(239,68,68,0.9);"></div>
        </div>
        <div id="${statusId}" style="background:#0f172a; color:#e2e8f0; font-size:11.5px; padding:6px 10px; text-align:center; line-height:1.45;">
            📷 掃描中… 請把手機載具條碼對準紅線（筆電鏡頭建議離 15～25cm、手機螢幕調暗一點減少反光）
        </div>
    `;
    regionEl.style.display = "block";
    activeScannerRegionId = regionId;

    try {
        const formatsToSupport = (typeof Html5QrcodeSupportedFormats !== "undefined")
            ? [
                Html5QrcodeSupportedFormats.CODE_39,
                Html5QrcodeSupportedFormats.CODE_128,
                Html5QrcodeSupportedFormats.QR_CODE
            ]
            : undefined;

        // 重點：formatsToSupport 與 useBarCodeDetectorIfSupported 必須傳在建構子！
        const ctorConfig = {
            verbose: false,
            experimentalFeatures: { useBarCodeDetectorIfSupported: true }
        };
        if (formatsToSupport) ctorConfig.formatsToSupport = formatsToSupport;

        activeHtml5Scanner = new Html5Qrcode(innerId, ctorConfig);

        // 優先選擇後鏡頭（手機/平板），筆電則直接取內建鏡頭並要求 720p 高解析度
        let cameraIdOrConfig = { facingMode: "environment" };
        try {
            const cameras = await Html5Qrcode.getCameras();
            if (cameras && cameras.length > 0) {
                const backCam = cameras.find(c => /back|rear|environment/i.test(c.label || ""));
                const chosen = backCam || cameras[0];
                cameraIdOrConfig = chosen.id;
            }
        } catch (camErr) {
            console.warn("getCameras fallback:", camErr);
        }

        const scanConfig = {
            fps: 15,
            // 不裁切過小 qrbox，保留 Code 39 左右兩端空白區 (Quiet Zone) 才掃得出來！
            disableFlip: false,
            videoConstraints: {
                width: { ideal: 1280 },
                height: { ideal: 720 }
            }
        };

        const onScanSuccess = async (decodedText) => {
            const raw = (decodedText || "").trim().toUpperCase().replace(/^\*+|\*+$/g, "");
            const match = raw.match(/\/[0-9A-Z.\-+]{7}/);
            const statusEl = document.getElementById(statusId);
            if (match) {
                const carrier = match[0];
                const inp = document.getElementById(targetInputId);
                if (inp) inp.value = carrier;
                showAdminToast(`✅ 已成功掃描手機載具：${carrier}`);
                await stopCarrierCameraScanner();
            } else if (statusEl && raw) {
                statusEl.textContent = `🔎 讀到條碼「${raw}」（非 / 開頭 8 碼載具，請對準手機條碼）`;
            }
        };

        try {
            await activeHtml5Scanner.start(cameraIdOrConfig, scanConfig, onScanSuccess, () => {});
        } catch (hdErr) {
            // 若部分筆電不支援 720p videoConstraints，自動降回預設解析度重試
            console.warn("HD camera constraint fallback:", hdErr);
            await activeHtml5Scanner.start(cameraIdOrConfig, { fps: 15, disableFlip: false }, onScanSuccess, () => {});
        }
    } catch (err) {
        console.error("Camera scanner error:", err);
        showAdminToast("⚠️ 無法開啟鏡頭（請確認瀏覽器已允許相機權限），可直接手動輸入載具");
        await stopCarrierCameraScanner();
    }
}

function openCollectInvoiceModal(orderId) {
    const list = (typeof allOrders !== "undefined" && Array.isArray(allOrders) && allOrders.length > 0)
        ? allOrders
        : (typeof allKdsOrders !== "undefined" && Array.isArray(allKdsOrders) ? allKdsOrders : []);
    const order = list.find(o => o.id === orderId);
    if (!order) return;

    document.getElementById("collectOrderId").value = order.id;
    document.getElementById("collectPaymentMethod").value = order.paymentMethod || "Cash";
    document.getElementById("collectCarrierId").value = order.carrierId || "";
    document.getElementById("collectBuyerTaxId").value = order.buyerTaxId || "";
    document.getElementById("collectBuyerTitle").value = order.buyerTitle || "";

    const summaryBox = document.getElementById("collectOrderSummaryBox");
    if (summaryBox) {
        summaryBox.innerHTML = `
            <div><strong>單號：</strong>${order.orderNumber} · <strong>顧客：</strong>${order.customerName}</div>
            <div style="font-size:18px; font-weight:900; color:#065f46; margin-top:4px;">應收總金額：NT$ ${order.totalAmount}</div>
        `;
    }

    document.getElementById("collectInvoiceModalBackdrop").classList.add("show");
}

async function closeCollectInvoiceModal() {
    await stopCarrierCameraScanner();
    document.getElementById("collectInvoiceModalBackdrop").classList.remove("show");
}

async function submitCollectAndInvoice() {
    const orderId = document.getElementById("collectOrderId").value;
    const paymentMethod = document.getElementById("collectPaymentMethod").value;
    const carrierId = (document.getElementById("collectCarrierId").value || "").trim().toUpperCase();
    const buyerTaxId = (document.getElementById("collectBuyerTaxId").value || "").trim();
    const buyerTitle = (document.getElementById("collectBuyerTitle").value || "").trim();

    if (buyerTaxId && !/^\d{8}$/.test(buyerTaxId)) {
        showAdminToast("統一編號須為 8 碼數字");
        return;
    }
    if (!buyerTaxId && carrierId && !/^\/[0-9A-Z.\-+]{7}$/.test(carrierId)) {
        showAdminToast("手機載具格式錯誤（應為 / 開頭共 8 碼）");
        return;
    }

    const btn = document.getElementById("btnConfirmCollectInvoice");
    if (btn) { btn.disabled = true; btn.textContent = "⏳ 開立發票中..."; }

    try {
        const res = await fetch(`/api/admin/orders/${orderId}/collect-and-invoice`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                paymentMethod,
                carrierId: carrierId || null,
                buyerTaxId: buyerTaxId || null,
                buyerTitle: buyerTitle || null
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            showAdminToast(`❌ ${data.message || "開立發票失敗"}`);
            return;
        }

        await closeCollectInvoiceModal();
        showAdminToast(`✅ 收款完成！${data.message} (${formatInvNum(data.invoice.invoiceNumber)})`);
        loadKdsOrders();
        loadAdminStats();
        await openReceiptModal(orderId, data.printMode, true);
    } catch (err) {
        console.error(err);
        showAdminToast("❌ 連線異常，請重試");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "✅ 確認收款並開立發票"; }
    }
}

// 4.2 情境 4：Uber Eats / 散客手動輸入金額快速開發票
function openManualInvoiceModal(source = "UberEats") {
    document.getElementById("manualInvSource").value = source;
    document.getElementById("manualInvAmount").value = "";
    document.getElementById("manualInvCarrierId").value = "";
    document.getElementById("manualInvTaxId").value = "";
    document.getElementById("manualInvRemark").value = "";
    onManualSourceChange();
    document.getElementById("manualInvoiceModalBackdrop").classList.add("show");
    setTimeout(() => document.getElementById("manualInvAmount")?.focus(), 100);
}

function onManualSourceChange() {
    const src = document.getElementById("manualInvSource")?.value;
    const itemInp = document.getElementById("manualInvItemName");
    if (itemInp) {
        itemInp.value = src === "WalkIn" ? "Golden Corn 現場餐點" : "Uber Eats 美式煙燻餐點";
    }
}

async function closeManualInvoiceModal() {
    await stopCarrierCameraScanner();
    document.getElementById("manualInvoiceModalBackdrop").classList.remove("show");
}

async function submitManualInvoice() {
    const source = document.getElementById("manualInvSource").value;
    const amount = Number(document.getElementById("manualInvAmount").value);
    const itemName = (document.getElementById("manualInvItemName").value || "").trim();
    const carrierId = (document.getElementById("manualInvCarrierId").value || "").trim().toUpperCase();
    const buyerTaxId = (document.getElementById("manualInvTaxId").value || "").trim();
    const remark = (document.getElementById("manualInvRemark").value || "").trim();

    if (!amount || amount <= 0) {
        showAdminToast("請輸入正確的發票金額（大於 0）");
        document.getElementById("manualInvAmount")?.focus();
        return;
    }
    if (buyerTaxId && !/^\d{8}$/.test(buyerTaxId)) {
        showAdminToast("統一編號須為 8 碼數字");
        return;
    }
    if (!buyerTaxId && carrierId && !/^\/[0-9A-Z.\-+]{7}$/.test(carrierId)) {
        showAdminToast("手機載具格式錯誤（應為 / 開頭共 8 碼）");
        return;
    }

    const btn = document.getElementById("btnSubmitManualInv");
    if (btn) { btn.disabled = true; btn.textContent = "⏳ 開立中..."; }

    try {
        const res = await fetch("/api/admin/invoice/manual", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                source,
                amount,
                itemName,
                carrierId: carrierId || null,
                buyerTaxId: buyerTaxId || null,
                remark: remark || null
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            showAdminToast(`❌ ${data.message || "開立失敗"}`);
            return;
        }

        await closeManualInvoiceModal();
        showAdminToast(`✅ ${data.message}：${formatInvNum(data.invoice.invoiceNumber)}`);

        // 直接用同一個 58mm 列印視窗印出 Uber Eats 電子發票證明聯 + 銷貨明細
        const fakeReceiptData = {
            storeName: data.storeName,
            phone: data.phone,
            address: data.address,
            sellerName: data.invoice.sellerName,
            sellerTaxId: data.invoice.sellerTaxId,
            order: {
                id: null,
                orderNumber: source === "UberEats" ? `UE-${new Date().toTimeString().slice(0,8).replace(/:/g,'')}` : "現場散客",
                diningType: "Takeout",
                customerName: source === "UberEats" ? "Uber Eats 顧客" : "現場顧客",
                customerPhone: "-",
                pickupTime: "外送 / 現場",
                paymentMethod: source === "UberEats" ? "UberEats" : "Cash",
                paymentStatus: "Paid",
                customerNote: data.remark,
                totalAmount: data.invoice.totalAmount,
                carrierId: data.invoice.carrierId,
                buyerTaxId: data.invoice.buyerTaxId,
                invoiceStatus: "Issued",
                invoiceNumber: data.invoice.invoiceNumber,
                invoiceRandomNumber: data.invoice.randomNumber,
                invoiceBarcode: data.invoice.barcode,
                invoiceQrLeft: data.invoice.qrCodeLeft,
                invoiceQrRight: data.invoice.qrCodeRight,
                invoiceIssuedAt: data.invoice.issuedAt,
                createdAt: new Date().toISOString(),
                items: [{
                    menuItemName: data.itemName,
                    quantity: 1,
                    subTotal: data.invoice.totalAmount,
                    selectedOptionsSummary: "",
                    itemNote: ""
                }]
            }
        };

        await renderReceiptView(fakeReceiptData, data.printMode);
        document.getElementById("receiptModalBackdrop").classList.add("show");
        setTimeout(() => { window.print(); }, 350);
    } catch (err) {
        console.error(err);
        showAdminToast("❌ 連線失敗，請檢查網路");
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = "🧾 開立並印出發票"; }
    }
}

// 5. Menu & Inventory Management & Category Management
let allCategories = [];

async function loadAdminMenu() {
    const tbody = document.getElementById("adminMenuTableBody");
    if (!tbody) return;

    try {
        await loadAdminCategories();

        const res = await fetch("/api/admin/menu");
        if (!res.ok) return;

        allMenuItems = await res.json();
        let html = "";

        // Render Fast Daily Quota Grid
        renderDailyStockFastGrid(allMenuItems);

        allMenuItems.forEach(item => {
            const imgUrl = item.imageUrl || "/img/2.jpg";
            const isManaged = item.stockQuantity !== null && item.stockQuantity !== undefined;
            const isSoldOut = !item.isAvailable || (isManaged && item.stockQuantity <= 0);

            let stockDisplay = "";
            if (!isManaged) {
                stockDisplay = `
                    <div style="display:flex; align-items:center; gap:6px;">
                        <span style="color:#059669; font-weight:700; font-size:13px;">♾️ 不限數量</span>
                        <button type="button" style="font-size:11px; padding:2px 8px; background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; border-radius:4px; cursor:pointer; font-weight:700;" onclick="promptSetStock(${item.id}, '${item.name.replace(/'/g, "\\'")}')">設限額</button>
                    </div>
                `;
            } else {
                stockDisplay = `
                    <div>
                        <div style="display:inline-flex; align-items:center; gap:4px;">
                            <button type="button" style="width:24px; height:24px; border:1px solid #cbd5e1; background:#fff; border-radius:4px; font-weight:900; cursor:pointer;" onclick="quickStepStock(${item.id}, -1)">-</button>
                            <input type="number" id="inlineStockInput_${item.id}" value="${item.stockQuantity}" style="width:48px; height:24px; text-align:center; font-weight:800; font-size:13px; border:1px solid #cbd5e1; border-radius:4px;" onchange="saveInlineStock(${item.id})">
                            <button type="button" style="width:24px; height:24px; border:1px solid #cbd5e1; background:#fff; border-radius:4px; font-weight:900; cursor:pointer;" onclick="quickStepStock(${item.id}, 1)">+</button>
                            <button type="button" style="font-size:10px; padding:2px 5px; background:#f1f5f9; border:1px solid #cbd5e1; border-radius:4px; cursor:pointer;" onclick="setStockUnlimited(${item.id})" title="改為不限數量">不限</button>
                        </div>
                        <div style="font-size:11px; margin-top:2px;">
                            ${item.stockQuantity <= 0 ? '<span style="color:#dc2626; font-weight:700;">🔴 剩 0 份 (已自動售完)</span>' : `<span style="color:#2563eb; font-weight:700;">📦 剩餘 ${item.stockQuantity} 份</span>`}
                        </div>
                    </div>
                `;
            }

            html += `
                <tr>
                    <td style="width:50px;">
                        <img src="${imgUrl}" alt="${item.name}" style="width:45px; height:45px; object-fit:cover; border-radius:6px; border:1px solid #e2e8f0;">
                    </td>
                    <td>
                        <strong>${item.name}</strong>
                        ${item.requiresPlateSides ? '<span style="background:#dcfce7; color:#166534; font-size:10px; font-weight:800; padding:1px 6px; border-radius:4px; margin-left:4px;">餐盤自選配料</span>' : ''}
                        <br><small style="color:var(--admin-muted);">${item.englishName || ''}</small>
                    </td>
                    <td>${item.category ? item.category.name : '-'}</td>
                    <td><strong>NT$ ${item.price}</strong></td>
                    <td>${item.badge ? `<span style="background:#fef3c7; color:#92400e; font-size:11px; padding:2px 6px; border-radius:4px; font-weight:700;">${item.badge}</span>` : '-'}</td>
                    <td>${stockDisplay}</td>
                    <td>
                        <label class="stock-toggle-switch">
                            <span class="switch">
                                <input type="checkbox" ${item.isAvailable && (!isManaged || item.stockQuantity > 0) ? 'checked' : ''} onchange="toggleItemStock(${item.id})">
                                <span class="slider"></span>
                            </span>
                            <span style="font-size:13px; font-weight:700; color:${item.isAvailable && (!isManaged || item.stockQuantity > 0) ? '#16a34a' : '#dc2626'};">
                                ${item.isAvailable && (!isManaged || item.stockQuantity > 0) ? '供應中' : '已售完'}
                            </span>
                        </label>
                    </td>
                    <td>
                        <div style="display:flex; gap:6px;">
                            <button class="btn-kds-action print" style="padding:4px 8px; font-size:12px;" onclick="openEditItemModal(${item.id})">✏️ 編輯</button>
                            <button class="btn-kds-action cancel" style="padding:4px 8px; font-size:12px;" onclick="deleteMenuItem(${item.id})">🗑️ 刪除</button>
                        </div>
                    </td>
                </tr>
            `;
        });

        tbody.innerHTML = html;
        renderOptionStockToggles();

    } catch (err) {
        console.error("Failed to load menu items:", err);
    }
}

function renderDailyStockFastGrid(items) {
    const grid = document.getElementById("dailyStockFastGrid");
    if (!grid) return;

    let html = "";
    items.forEach(item => {
        const isManaged = item.stockQuantity !== null && item.stockQuantity !== undefined;
        const qtyVal = isManaged ? item.stockQuantity : "";
        const isSoldOut = !item.isAvailable || (isManaged && item.stockQuantity <= 0);

        let statusBadge = `<span style="font-size:11px; font-weight:800; color:#059669; background:#ecfdf5; padding:2px 8px; border-radius:12px; border:1px solid #a7f3d0;">♾️ 不限數量</span>`;
        if (isSoldOut) {
            statusBadge = `<span style="font-size:11px; font-weight:800; color:#dc2626; background:#fef2f2; padding:2px 8px; border-radius:12px; border:1px solid #fecaca;">🔴 已售完 (0 份)</span>`;
        } else if (isManaged) {
            statusBadge = `<span style="font-size:11px; font-weight:800; color:#2563eb; background:#eff6ff; padding:2px 8px; border-radius:12px; border:1px solid #bfdbfe;">📦 剩 ${item.stockQuantity} 份</span>`;
        }

        html += `
            <div style="background:#ffffff; border:1px solid ${isSoldOut ? '#fca5a5' : '#cbd5e1'}; border-radius:10px; padding:12px 14px; display:flex; flex-direction:column; justify-content:space-between; gap:8px; box-shadow:0 1px 3px rgba(0,0,0,0.05);">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                    <div>
                        <div style="font-weight:800; font-size:14px; color:#1e293b;">${item.name}</div>
                        <div style="font-size:11px; color:#64748b;">${item.category ? item.category.name : ''} · NT$ ${item.price}</div>
                    </div>
                    <div>${statusBadge}</div>
                </div>

                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:4px;">
                    <span style="font-size:12px; font-weight:700; color:#475569;">今日配額:</span>
                    <div style="display:inline-flex; align-items:center; gap:4px;">
                        <button type="button" style="width:28px; height:28px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:6px; font-weight:900; cursor:pointer;" onclick="quickStepStock(${item.id}, -1)">-</button>
                        <input type="number" id="batchStockInput_${item.id}" class="daily-quota-input" data-id="${item.id}" value="${qtyVal}" placeholder="不限" style="width:55px; height:28px; text-align:center; font-size:13px; font-weight:800; border:1px solid #cbd5e1; border-radius:6px; background:#ffffff;" onchange="saveSingleStock(${item.id})">
                        <button type="button" style="width:28px; height:28px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:6px; font-weight:900; cursor:pointer;" onclick="quickStepStock(${item.id}, 1)">+</button>
                        <button type="button" style="font-size:11px; padding:3px 6px; background:#e2e8f0; border:1px solid #cbd5e1; border-radius:6px; cursor:pointer; font-weight:700;" onclick="setStockUnlimited(${item.id})" title="設為不限數量">不限</button>
                    </div>
                </div>
            </div>
        `;
    });

    grid.innerHTML = html;
}

async function loadAdminCategories() {
    try {
        const res = await fetch("/api/admin/categories");
        if (res.ok) {
            allCategories = await res.json();
            populateCategoryDropdown();
        }
    } catch (e) {
        console.error("Failed to load categories:", e);
    }
}

function populateCategoryDropdown(selectedCatId) {
    const select = document.getElementById("editItemCategory");
    if (!select) return;

    select.innerHTML = allCategories.map(c => `
        <option value="${c.id}" ${c.id === selectedCatId ? 'selected' : ''}>
            ${c.name} (${c.englishName || ''})
        </option>
    `).join("");
}

function openCreateItemModal() {
    document.getElementById("editItemId").value = "";
    document.getElementById("editItemName").value = "";
    document.getElementById("editItemEnglish").value = "";
    document.getElementById("editItemPrice").value = "";
    document.getElementById("editItemBadge").value = "";
    if (document.getElementById("editItemStock")) document.getElementById("editItemStock").value = "";
    document.getElementById("editItemOrder").value = "1";
    document.getElementById("editItemImageUrl").value = "/img/2.jpg";
    updateItemImagePreview("/img/2.jpg");
    document.getElementById("editItemRequiresPlateSides").checked = false;
    document.getElementById("editItemDesc").value = "";
    
    document.getElementById("editItemModalTitle").textContent = "➕ 新增餐點品項";
    document.getElementById("editItemModalSubtitle").textContent = "填寫餐點資料以新增至線上點餐菜單";

    populateCategoryDropdown(allCategories.length > 0 ? allCategories[0].id : 1);
    document.getElementById("editItemModalBackdrop").classList.add("show");
}

function openEditItemModal(itemId) {
    const item = allMenuItems.find(i => i.id === itemId);
    if (!item) return;

    document.getElementById("editItemId").value = item.id;
    document.getElementById("editItemName").value = item.name;
    document.getElementById("editItemEnglish").value = item.englishName || "";
    document.getElementById("editItemPrice").value = item.price;
    document.getElementById("editItemBadge").value = item.badge || "";
    if (document.getElementById("editItemStock")) {
        document.getElementById("editItemStock").value = (item.stockQuantity !== null && item.stockQuantity !== undefined) ? item.stockQuantity : "";
    }
    document.getElementById("editItemOrder").value = item.displayOrder || 1;
    document.getElementById("editItemImageUrl").value = item.imageUrl || "/img/2.jpg";
    updateItemImagePreview(item.imageUrl || "/img/2.jpg");
    document.getElementById("editItemRequiresPlateSides").checked = !!item.requiresPlateSides;
    document.getElementById("editItemDesc").value = item.description || "";
    
    document.getElementById("editItemModalTitle").textContent = "✏️ 編輯餐點品項";
    document.getElementById("editItemModalSubtitle").textContent = `修改「${item.name}」的品名、價格或分類`;

    populateCategoryDropdown(item.categoryId);
    document.getElementById("editItemModalBackdrop").classList.add("show");
}

function closeEditItemModal() {
    document.getElementById("editItemModalBackdrop").classList.remove("show");
}

function updateItemImagePreview(url) {
    const preview = document.getElementById("editItemImagePreview");
    if (preview) {
        preview.src = url || "/img/2.jpg";
    }
}

function selectPresetImage(url) {
    const input = document.getElementById("editItemImageUrl");
    if (input) {
        input.value = url;
        updateItemImagePreview(url);
    }
}

async function saveMenuItem() {
    const id = document.getElementById("editItemId").value;
    const name = document.getElementById("editItemName").value.trim();
    const englishName = document.getElementById("editItemEnglish").value.trim();
    const price = parseFloat(document.getElementById("editItemPrice").value) || 0;
    const badge = document.getElementById("editItemBadge").value.trim();
    const stockVal = document.getElementById("editItemStock") ? document.getElementById("editItemStock").value.trim() : "";
    const stockQuantity = (stockVal === "" || stockVal === "-1") ? null : Math.max(0, parseInt(stockVal) || 0);
    const displayOrder = parseInt(document.getElementById("editItemOrder").value) || 1;
    const imageUrl = document.getElementById("editItemImageUrl").value.trim() || "/img/2.jpg";
    const requiresPlateSides = document.getElementById("editItemRequiresPlateSides").checked;
    const desc = document.getElementById("editItemDesc").value.trim();
    const categoryId = parseInt(document.getElementById("editItemCategory").value) || 1;

    if (!name) {
        showAdminToast("⚠️ 請填寫餐點名稱");
        return;
    }
    if (price <= 0) {
        showAdminToast("⚠️ 請填寫正確售價");
        return;
    }

    const payload = {
        name,
        englishName,
        price,
        badge,
        imageUrl,
        requiresPlateSides,
        displayOrder,
        description: desc,
        categoryId,
        stockQuantity: stockQuantity,
        isAvailable: stockQuantity === null || stockQuantity > 0
    };

    try {
        const url = id ? `/api/admin/menu/${id}` : "/api/admin/menu";
        const method = id ? "PUT" : "POST";

        const res = await fetch(url, {
            method: method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            showAdminToast(id ? "✅ 餐點已成功修改！" : "✅ 新餐點已成功新增！");
            closeEditItemModal();
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "儲存失敗");
        }
    } catch (e) {
        showAdminToast("儲存失敗，請檢查網路連線");
    }
}

// Stock Stepper / Inline Management Functions
async function quickStepStock(itemId, delta) {
    const item = allMenuItems.find(i => i.id === itemId);
    let currentVal = (item && item.stockQuantity !== null && item.stockQuantity !== undefined) ? item.stockQuantity : 0;
    
    const inlineInput = document.getElementById(`inlineStockInput_${itemId}`);
    const batchInput = document.getElementById(`batchStockInput_${itemId}`);
    if (inlineInput && inlineInput.value !== "") {
        currentVal = parseInt(inlineInput.value) || 0;
    } else if (batchInput && batchInput.value !== "") {
        currentVal = parseInt(batchInput.value) || 0;
    }

    const newVal = Math.max(0, currentVal + delta);
    await updateItemStockOnServer(itemId, newVal);
}

async function saveInlineStock(itemId) {
    const input = document.getElementById(`inlineStockInput_${itemId}`);
    if (!input) return;
    const valStr = input.value.trim();
    const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
    await updateItemStockOnServer(itemId, qty);
}

async function saveSingleStock(itemId) {
    const input = document.getElementById(`batchStockInput_${itemId}`);
    if (!input) return;
    const valStr = input.value.trim();
    const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
    await updateItemStockOnServer(itemId, qty);
}

async function setStockUnlimited(itemId) {
    await updateItemStockOnServer(itemId, null);
}

function promptSetStock(itemId, itemName) {
    const current = allMenuItems.find(i => i.id === itemId);
    const defaultVal = (current && current.stockQuantity !== null) ? current.stockQuantity : 15;
    const input = prompt(`請輸入「${itemName}」今日準備的限量份數：\n(輸入數字，例如 15；或輸入 -1 代表不限數量)`, defaultVal);
    if (input === null) return;
    const valStr = input.trim();
    const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
    updateItemStockOnServer(itemId, qty);
}

async function updateItemStockOnServer(itemId, qty) {
    const item = allMenuItems.find(i => i.id === itemId);
    const itemName = item ? item.name : "此餐點";

    try {
        const res = await fetch(`/api/admin/menu/${itemId}/stock`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stockQuantity: qty })
        });

        if (res.ok) {
            if (qty === null) {
                showAdminToast(`「${itemName}」已改為 ♾️ 不限數量`);
            } else if (qty === 0) {
                showAdminToast(`「${itemName}」庫存為 0，已自動顯示已售完 🔴`);
            } else {
                showAdminToast(`「${itemName}」今日剩餘數量更新為 ${qty} 份 📦`);
            }
            loadAdminMenu();
        } else {
            showAdminToast("庫存更新失敗");
        }
    } catch (e) {
        showAdminToast("連線錯誤，更新失敗");
    }
}

async function saveAllDailyStockBatch() {
    const inputs = document.querySelectorAll(".daily-quota-input");
    if (!inputs || inputs.length === 0) return;

    const payload = [];
    inputs.forEach(inp => {
        const id = parseInt(inp.getAttribute("data-id"));
        const valStr = inp.value.trim();
        const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
        payload.push({ id, stockQuantity: qty });
    });

    try {
        const res = await fetch("/api/admin/menu/batch-stock", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            showAdminToast("✅ 今日所有餐點庫存配額已成功儲存！");
            loadAdminMenu();
        } else {
            showAdminToast("批次更新失敗");
        }
    } catch (e) {
        showAdminToast("連線錯誤，更新失敗");
    }
}

async function deleteMenuItem(itemId) {
    const item = allMenuItems.find(i => i.id === itemId);
    const itemName = item ? item.name : "此餐點";

    if (!confirm(`確定要刪除「${itemName}」嗎？刪除後前台將不再顯示此品項。`)) {
        return;
    }

    try {
        const res = await fetch(`/api/admin/menu/${itemId}`, { method: "DELETE" });
        if (res.ok) {
            showAdminToast(`🗑️ 已刪除「${itemName}」`);
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "刪除失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

// Category Management Functions
function openCategoryManagerModal() {
    renderCategoryList();
    resetCategoryForm();
    document.getElementById("categoryModalBackdrop").classList.add("show");
}

function closeCategoryManagerModal() {
    document.getElementById("categoryModalBackdrop").classList.remove("show");
}

function renderCategoryList() {
    const container = document.getElementById("adminCategoryListContainer");
    if (!container) return;

    if (allCategories.length === 0) {
        container.innerHTML = `<div style="color:var(--admin-muted); font-size:13px;">目前尚無分類</div>`;
        return;
    }

    let html = `
        <table style="width:100%; border-collapse:collapse; font-size:13px;">
            <thead>
                <tr style="border-bottom:2px solid var(--admin-border); text-align:left;">
                    <th style="padding:6px;">排序</th>
                    <th style="padding:6px;">分類名稱</th>
                    <th style="padding:6px;">英文名稱</th>
                    <th style="padding:6px; text-align:right;">操作</th>
                </tr>
            </thead>
            <tbody>
    `;

    allCategories.forEach(cat => {
        html += `
            <tr style="border-bottom:1px solid var(--admin-border);">
                <td style="padding:8px 6px;">#${cat.displayOrder}</td>
                <td style="padding:8px 6px; font-weight:700;">${cat.name}</td>
                <td style="padding:8px 6px; color:var(--admin-muted);">${cat.englishName || '-'}</td>
                <td style="padding:8px 6px; text-align:right;">
                    <button class="btn-kds-action print" style="padding:2px 6px; font-size:11px;" onclick="editCategoryInline(${cat.id})">編輯</button>
                    <button class="btn-kds-action cancel" style="padding:2px 6px; font-size:11px;" onclick="deleteCategory(${cat.id})">刪除</button>
                </td>
            </tr>
        `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

function resetCategoryForm() {
    document.getElementById("manageCatId").value = "";
    document.getElementById("manageCatName").value = "";
    document.getElementById("manageCatEng").value = "";
    document.getElementById("manageCatOrder").value = (allCategories.length + 1).toString();
    document.getElementById("manageCatDesc").value = "";
    document.getElementById("catFormTitle").textContent = "➕ 新增分類";
    const cancelBtn = document.getElementById("btnCancelCatEdit");
    if (cancelBtn) cancelBtn.style.display = "none";
}

function editCategoryInline(catId) {
    const cat = allCategories.find(c => c.id === catId);
    if (!cat) return;

    document.getElementById("manageCatId").value = cat.id;
    document.getElementById("manageCatName").value = cat.name;
    document.getElementById("manageCatEng").value = cat.englishName || "";
    document.getElementById("manageCatOrder").value = cat.displayOrder;
    document.getElementById("manageCatDesc").value = cat.description || "";
    document.getElementById("catFormTitle").textContent = `✏️ 編輯分類「${cat.name}」`;
    
    const cancelBtn = document.getElementById("btnCancelCatEdit");
    if (cancelBtn) cancelBtn.style.display = "inline-block";
}

async function saveCategory() {
    const id = document.getElementById("manageCatId").value;
    const name = document.getElementById("manageCatName").value.trim();
    const englishName = document.getElementById("manageCatEng").value.trim();
    const displayOrder = parseInt(document.getElementById("manageCatOrder").value) || 1;
    const desc = document.getElementById("manageCatDesc").value.trim();

    if (!name) {
        showAdminToast("⚠️ 請輸入分類名稱");
        return;
    }

    const payload = {
        name,
        englishName,
        displayOrder,
        description: desc,
        isActive: true
    };

    try {
        const url = id ? `/api/admin/categories/${id}` : "/api/admin/categories";
        const method = id ? "PUT" : "POST";

        const res = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            showAdminToast(id ? "✅ 分類已更新" : "✅ 分類已新增");
            await loadAdminCategories();
            renderCategoryList();
            resetCategoryForm();
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "儲存分類失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

async function deleteCategory(catId) {
    const cat = allCategories.find(c => c.id === catId);
    const catName = cat ? cat.name : "此分類";

    if (!confirm(`確定要刪除分類「${catName}」嗎？若底下有餐點將無法刪除。`)) {
        return;
    }

    try {
        const res = await fetch(`/api/admin/categories/${catId}`, { method: "DELETE" });
        if (res.ok) {
            showAdminToast(`🗑️ 分類「${catName}」已刪除`);
            await loadAdminCategories();
            renderCategoryList();
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "刪除失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

let allOptionItems = [];

function escapeHtmlAdmin(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function renderOptionStockToggles() {
    const container = document.getElementById("adminOptionsStockContainer");
    if (!container) return;

    const optionMap = new Map();
    allMenuItems.forEach(m => {
        (m.optionGroups || []).forEach(g => {
            (g.options || []).forEach(o => {
                const key = `${g.name}::${o.name}`;
                if (!optionMap.has(key)) {
                    optionMap.set(key, {
                        ...o,
                        groupName: g.name,
                        groupOrder: g.name === "美式餐盤自選配料" ? 1 : (g.name === "限量加購" ? 2 : (g.name === "口味選擇" ? 3 : (g.displayOrder || 4)))
                    });
                }
            });
        });
    });

    allOptionItems = Array.from(optionMap.values()).sort((a, b) => {
        if (a.groupOrder !== b.groupOrder) return a.groupOrder - b.groupOrder;
        if ((a.displayOrder || 0) !== (b.displayOrder || 0)) return (a.displayOrder || 0) - (b.displayOrder || 0);
        return (a.id || 0) - (b.id || 0);
    });

    if (allOptionItems.length === 0) {
        container.innerHTML = `<div style="color:var(--admin-muted); font-size:13px; padding:12px;">目前尚無配菜或加購品項，請點擊右上角「➕ 新增配菜 / 加購」建立。</div>`;
        return;
    }

    // Group options clearly by OptionGroup (美式餐盤自選配料 vs 限量加購 vs others)
    const groupedMap = new Map();
    allOptionItems.forEach(opt => {
        const gName = opt.groupName || "美式餐盤自選配料";
        if (!groupedMap.has(gName)) groupedMap.set(gName, []);
        groupedMap.get(gName).push(opt);
    });

    let html = "";
    groupedMap.forEach((groupOpts, groupName) => {
        const isMainSide = groupName === "美式餐盤自選配料";
        const isFlavor = groupName === "口味選擇";
        const groupIcon = isMainSide ? "🥗" : (isFlavor ? "🍗" : "🍚");
        const groupHint = isMainSide
            ? "餐盤必選 1 項 · 點擊名稱或「編輯」即可修改"
            : (isFlavor ? "單品必選口味（如燒烤萊姆二節翅：原味 / BBQ）" : "限量加購項目 · 可自由調整加價與庫存");
        const headerBg = isMainSide ? "#f0fdf4" : (isFlavor ? "#fff7ed" : "#fefce8");
        const headerBorder = isMainSide ? "#bbf7d0" : (isFlavor ? "#fed7aa" : "#fde68a");
        const headerColor = isMainSide ? "#166534" : (isFlavor ? "#9a3412" : "#92400e");

        html += `
            <div>
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; background:${headerBg}; border:1px solid ${headerBorder}; border-radius:8px; padding:8px 12px; margin-bottom:10px;">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span style="font-size:15px;">${groupIcon}</span>
                        <strong style="font-size:14px; color:${headerColor};">${escapeHtmlAdmin(groupName)}（共 ${groupOpts.length} 項）</strong>
                        <span style="font-size:12px; color:#64748b;">${groupHint}</span>
                    </div>
                    <button type="button" class="btn-kds-action print" style="padding:4px 10px; font-size:12px; background:#ffffff; color:${headerColor}; border:1px solid ${headerBorder};" onclick="openCreateOptionModal('${escapeHtmlAdmin(groupName)}')">
                        ➕ 新增到此區
                    </button>
                </div>
                <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(310px, 1fr)); gap:12px;">
        `;

        groupOpts.forEach((opt, idx) => {
            const isManaged = opt.stockQuantity !== null && opt.stockQuantity !== undefined;
            const qtyVal = isManaged ? opt.stockQuantity : "";
            const isEffectivelyAvailable = !!opt.isAvailable && (!isManaged || opt.stockQuantity > 0);
            const canMoveUp = idx > 0;
            const canMoveDown = idx < groupOpts.length - 1;

            let statusBadge = `<span style="font-size:11px; font-weight:800; color:#059669; background:#ecfdf5; padding:2px 8px; border-radius:12px; border:1px solid #a7f3d0;">♾️ 不限數量</span>`;
            if (!isEffectivelyAvailable) {
                statusBadge = `<span style="font-size:11px; font-weight:800; color:#dc2626; background:#fef2f2; padding:2px 8px; border-radius:12px; border:1px solid #fecaca;">🔴 ${isManaged && opt.stockQuantity <= 0 ? '已售完 (0 份)' : '暫停供應'}</span>`;
            } else if (isManaged) {
                statusBadge = `<span style="font-size:11px; font-weight:800; color:${opt.stockQuantity <= 5 ? '#d97706' : '#2563eb'}; background:${opt.stockQuantity <= 5 ? '#fffbeb' : '#eff6ff'}; padding:2px 8px; border-radius:12px; border:1px solid ${opt.stockQuantity <= 5 ? '#fde68a' : '#bfdbfe'};">📦 剩 ${opt.stockQuantity} 份</span>`;
            }

            html += `
                <div style="background:#ffffff; border:1.5px solid ${!isEffectivelyAvailable ? '#fca5a5' : '#e2e8f0'}; border-radius:10px; padding:12px 14px; display:flex; flex-direction:column; gap:10px; box-shadow:0 1px 4px rgba(0,0,0,0.04);">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
                        <div style="min-width:0; cursor:pointer;" onclick="openEditOptionModal(${opt.id})" title="點擊編輯此配菜">
                            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:5px;">
                                <strong style="font-size:15px; color:#1e293b; text-decoration:underline dotted #cbd5e1; text-underline-offset:3px;">${escapeHtmlAdmin(opt.name)}</strong>
                            </div>
                            ${opt.englishName ? `<div style="font-size:11px; color:#64748b; margin-top:1px;">${escapeHtmlAdmin(opt.englishName)}</div>` : ''}
                            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-top:4px;">
                                <span style="font-size:12px; color:#b45309; background:#fef8e7; border:1px solid #f2da9d; padding:1px 7px; border-radius:6px; font-weight:800;">+NT$ ${opt.extraPrice}</span>
                                ${opt.tag ? `<span style="font-size:10px; background:#fef3c7; color:#92400e; padding:1px 6px; border-radius:4px; font-weight:700;">${escapeHtmlAdmin(opt.tag)}</span>` : ''}
                                <span style="font-size:10px; color:#94a3b8;">順序 #${idx + 1}</span>
                            </div>
                        </div>
                        <div style="display:flex; flex-direction:column; align-items:flex-end; gap:6px; flex-shrink:0;">
                            ${statusBadge}
                            <div style="display:flex; gap:4px; align-items:center;">
                                <button type="button" style="width:24px; height:24px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:5px; font-size:11px; cursor:${canMoveUp ? 'pointer' : 'not-allowed'}; opacity:${canMoveUp ? '1' : '0.35'};" ${canMoveUp ? `onclick="moveOptionOrder(${opt.id}, -1)"` : 'disabled'} title="往前移">⬆️</button>
                                <button type="button" style="width:24px; height:24px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:5px; font-size:11px; cursor:${canMoveDown ? 'pointer' : 'not-allowed'}; opacity:${canMoveDown ? '1' : '0.35'};" ${canMoveDown ? `onclick="moveOptionOrder(${opt.id}, 1)"` : 'disabled'} title="往後移">⬇️</button>
                                <button type="button" class="btn-kds-action print" style="padding:4px 10px; font-size:12px; font-weight:700;" onclick="openEditOptionModal(${opt.id})">✏️ 編輯</button>
                                <button type="button" class="btn-kds-action cancel" style="padding:4px 8px; font-size:12px;" onclick="deleteOptionItem(${opt.id})" title="刪除配菜">🗑️</button>
                            </div>
                        </div>
                    </div>

                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding-top:8px; border-top:1px dashed #cbd5e1; flex-wrap:wrap;">
                        <div style="display:inline-flex; align-items:center; gap:4px;">
                            <span style="font-size:11px; font-weight:700; color:#475569; margin-right:2px;">庫存:</span>
                            <button type="button" style="width:28px; height:28px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:6px; font-weight:900; cursor:pointer;" onclick="quickStepOptionStock(${opt.id}, -1)">-</button>
                            <input type="number" id="optionStockInput_${opt.id}" class="option-quota-input" data-id="${opt.id}" value="${qtyVal}" placeholder="不限" style="width:56px; height:28px; text-align:center; font-size:13px; font-weight:800; border:1px solid #cbd5e1; border-radius:6px; background:#ffffff;" onchange="saveSingleOptionStock(${opt.id})">
                            <button type="button" style="width:28px; height:28px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:6px; font-weight:900; cursor:pointer;" onclick="quickStepOptionStock(${opt.id}, 1)">+</button>
                            <button type="button" style="font-size:11px; padding:4px 7px; background:#e2e8f0; border:1px solid #cbd5e1; border-radius:6px; cursor:pointer; font-weight:700;" onclick="setOptionStockUnlimited(${opt.id})" title="改為不限數量">不限</button>
                        </div>
                        <label class="stock-toggle-switch" style="margin:0;">
                            <span class="switch">
                                <input type="checkbox" ${isEffectivelyAvailable ? 'checked' : ''} onchange="toggleOptionStock(${opt.id})">
                                <span class="slider"></span>
                            </span>
                            <span style="font-size:12px; font-weight:700; color:${isEffectivelyAvailable ? '#16a34a' : '#dc2626'};">
                                ${isEffectivelyAvailable ? '供應中' : '售完'}
                            </span>
                        </label>
                    </div>
                </div>
            `;
        });

        html += `</div></div>`;
    });

    container.innerHTML = html;
}

function handleEditOptionStockInput(el) {
    const valStr = (el.value || "").trim();
    const availCb = document.getElementById("editOptionAvailable");
    if (!availCb) return;
    if (valStr === "" || valStr === "-1") {
        availCb.checked = true;
    } else {
        const num = parseInt(valStr, 10);
        if (!isNaN(num)) {
            availCb.checked = num > 0;
        }
    }
}

function setEditOptionStockPreset(val) {
    const input = document.getElementById("editOptionStock");
    if (!input) return;
    input.value = val;
    handleEditOptionStockInput(input);
}

async function moveOptionOrder(optionId, direction) {
    const target = allOptionItems.find(o => o.id === optionId);
    if (!target) return;

    const sameGroup = allOptionItems.filter(o => (o.groupName || "美式餐盤自選配料") === (target.groupName || "美式餐盤自選配料"));
    const idx = sameGroup.findIndex(o => o.id === optionId);
    const swapIdx = idx + direction;
    if (idx < 0 || swapIdx < 0 || swapIdx >= sameGroup.length) return;

    const reordered = [...sameGroup];
    const tmp = reordered[idx];
    reordered[idx] = reordered[swapIdx];
    reordered[swapIdx] = tmp;

    const payload = reordered.map((o, i) => ({
        id: o.id,
        displayOrder: i + 1
    }));

    try {
        const res = await fetch("/api/admin/options/reorder", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        if (res.ok) {
            showAdminToast("✅ 配菜顯示順序已更新！");
            loadAdminMenu();
        } else {
            showAdminToast("排序更新失敗");
        }
    } catch (e) {
        showAdminToast("連線錯誤，排序更新失敗");
    }
}

function populateOptionGroupSelect(selectedGroup) {
    const select = document.getElementById("editOptionGroupName");
    if (!select) return;

    const defaults = [
        { value: "美式餐盤自選配料", label: "美式餐盤自選配料（餐盤必選 1 項）" },
        { value: "限量加購", label: "限量加購（可選購加點）" }
    ];

    const seen = new Set(defaults.map(d => d.value));
    allOptionItems.forEach(o => {
        if (o.groupName && !seen.has(o.groupName)) {
            seen.add(o.groupName);
            defaults.push({ value: o.groupName, label: o.groupName });
        }
    });

    select.innerHTML = defaults.map(g =>
        `<option value="${escapeHtmlAdmin(g.value)}" ${g.value === selectedGroup ? 'selected' : ''}>${escapeHtmlAdmin(g.label)}</option>`
    ).join("");
}

function openCreateOptionModal(defaultGroup) {
    const targetGroup = defaultGroup || "美式餐盤自選配料";
    document.getElementById("editOptionId").value = "";
    populateOptionGroupSelect(targetGroup);
    document.getElementById("editOptionName").value = "";
    document.getElementById("editOptionEnglish").value = "";
    document.getElementById("editOptionExtraPrice").value = "0";
    const groupCount = allOptionItems.filter(o => o.groupName === targetGroup).length;
    document.getElementById("editOptionOrder").value = String(groupCount + 1);
    document.getElementById("editOptionStock").value = "";
    document.getElementById("editOptionTag").value = targetGroup === "限量加購" ? "限量加購 售完為止" : "";
    document.getElementById("editOptionAvailable").checked = true;

    document.getElementById("editOptionModalTitle").textContent = "➕ 新增美式配菜 / 加購品項";
    document.getElementById("editOptionModalSubtitle").textContent = "新增後將自動同步至所有美式餐盤";
    document.getElementById("editOptionModalBackdrop").classList.add("show");
}

function openEditOptionModal(optionId) {
    const opt = allOptionItems.find(o => o.id === optionId);
    if (!opt) return;

    document.getElementById("editOptionId").value = opt.id;
    populateOptionGroupSelect(opt.groupName || "美式餐盤自選配料");
    document.getElementById("editOptionName").value = opt.name || "";
    document.getElementById("editOptionEnglish").value = opt.englishName || "";
    document.getElementById("editOptionExtraPrice").value = opt.extraPrice ?? 0;
    document.getElementById("editOptionOrder").value = opt.displayOrder || 1;
    document.getElementById("editOptionStock").value = (opt.stockQuantity !== null && opt.stockQuantity !== undefined) ? opt.stockQuantity : "";
    document.getElementById("editOptionTag").value = opt.tag || "";
    const isManaged = opt.stockQuantity !== null && opt.stockQuantity !== undefined;
    document.getElementById("editOptionAvailable").checked = !!opt.isAvailable && (!isManaged || opt.stockQuantity > 0);

    document.getElementById("editOptionModalTitle").textContent = "✏️ 編輯美式配菜 / 加購品項";
    document.getElementById("editOptionModalSubtitle").textContent = `修改「${opt.name}」的名稱、加價金額或庫存數量（同步所有美式餐盤）`;
    document.getElementById("editOptionModalBackdrop").classList.add("show");
}

function closeEditOptionModal() {
    document.getElementById("editOptionModalBackdrop").classList.remove("show");
}

async function saveOptionItem() {
    const id = document.getElementById("editOptionId").value;
    const groupName = document.getElementById("editOptionGroupName").value;
    const name = document.getElementById("editOptionName").value.trim();
    const englishName = document.getElementById("editOptionEnglish").value.trim();
    const extraPrice = Math.max(0, parseFloat(document.getElementById("editOptionExtraPrice").value) || 0);
    const displayOrder = parseInt(document.getElementById("editOptionOrder").value) || 1;
    const stockVal = document.getElementById("editOptionStock").value.trim();
    const stockQuantity = (stockVal === "" || stockVal === "-1") ? null : Math.max(0, parseInt(stockVal) || 0);
    const tag = document.getElementById("editOptionTag").value.trim();
    const isAvailable = document.getElementById("editOptionAvailable").checked && (stockQuantity === null || stockQuantity > 0);

    if (!name) {
        showAdminToast("⚠️ 請填寫配菜 / 加購名稱");
        return;
    }

    const payload = {
        groupName,
        name,
        englishName,
        extraPrice,
        displayOrder,
        stockQuantity,
        tag: tag || null,
        isAvailable
    };

    try {
        const url = id ? `/api/admin/options/${id}` : "/api/admin/options";
        const method = id ? "PUT" : "POST";

        const res = await fetch(url, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            showAdminToast(id ? `✅ 配菜「${name}」已更新並同步所有美式餐盤！` : `✅ 已新增配菜「${name}」並同步所有美式餐盤！`);
            closeEditOptionModal();
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "儲存配菜失敗");
        }
    } catch (e) {
        showAdminToast("儲存失敗，請檢查網路連線");
    }
}

async function deleteOptionItem(optionId) {
    const opt = allOptionItems.find(o => o.id === optionId);
    const optName = opt ? opt.name : "此配菜";

    if (!confirm(`確定要刪除配菜「${optName}」嗎？\n刪除後將同步從所有美式餐盤選項中移除。`)) {
        return;
    }

    try {
        const res = await fetch(`/api/admin/options/${optionId}`, { method: "DELETE" });
        if (res.ok) {
            showAdminToast(`🗑️ 已刪除配菜「${optName}」`);
            loadAdminMenu();
        } else {
            const err = await res.json().catch(() => ({}));
            showAdminToast(err.message || "刪除配菜失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

async function quickStepOptionStock(optionId, delta) {
    const opt = allOptionItems.find(o => o.id === optionId);
    let currentVal = (opt && opt.stockQuantity !== null && opt.stockQuantity !== undefined) ? opt.stockQuantity : 0;

    const input = document.getElementById(`optionStockInput_${optionId}`);
    if (input && input.value !== "") {
        currentVal = parseInt(input.value) || 0;
    }

    const newVal = Math.max(0, currentVal + delta);
    await updateOptionStockOnServer(optionId, newVal);
}

async function saveSingleOptionStock(optionId) {
    const input = document.getElementById(`optionStockInput_${optionId}`);
    if (!input) return;
    const valStr = input.value.trim();
    const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
    await updateOptionStockOnServer(optionId, qty);
}

async function setOptionStockUnlimited(optionId) {
    await updateOptionStockOnServer(optionId, null);
}

async function updateOptionStockOnServer(optionId, qty) {
    const opt = allOptionItems.find(o => o.id === optionId);
    const optName = opt ? opt.name : "此配菜";

    try {
        const res = await fetch(`/api/admin/options/${optionId}/stock`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ stockQuantity: qty })
        });

        if (res.ok) {
            if (qty === null) {
                showAdminToast(`配菜「${optName}」已改為 ♾️ 不限數量`);
            } else if (qty === 0) {
                showAdminToast(`配菜「${optName}」庫存為 0，已自動標記售完 🔴`);
            } else {
                showAdminToast(`配菜「${optName}」今日剩餘數量更新為 ${qty} 份 📦`);
            }
            loadAdminMenu();
        } else {
            showAdminToast("配菜庫存更新失敗");
        }
    } catch (e) {
        showAdminToast("連線錯誤，更新失敗");
    }
}

async function saveAllOptionStockBatch() {
    const inputs = document.querySelectorAll(".option-quota-input");
    if (!inputs || inputs.length === 0) return;

    const payload = [];
    inputs.forEach(inp => {
        const id = parseInt(inp.getAttribute("data-id"));
        const valStr = inp.value.trim();
        const qty = (valStr === "" || valStr === "-1") ? null : Math.max(0, parseInt(valStr) || 0);
        payload.push({ id, stockQuantity: qty });
    });

    try {
        const res = await fetch("/api/admin/options/batch-stock", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            showAdminToast("✅ 今日所有配菜與加購庫存已成功儲存！");
            loadAdminMenu();
        } else {
            showAdminToast("配菜庫存批次更新失敗");
        }
    } catch (e) {
        showAdminToast("連線錯誤，更新失敗");
    }
}

async function toggleItemStock(itemId) {
    try {
        const res = await fetch(`/api/admin/menu/${itemId}/toggle-availability`, { method: "POST" });
        if (res.ok) {
            showAdminToast("餐點庫存狀態已更新");
            loadAdminMenu();
        }
    } catch (e) {
        showAdminToast("更新庫存失敗");
    }
}

async function toggleOptionStock(optionId) {
    try {
        const res = await fetch(`/api/admin/options/${optionId}/toggle-availability`, { method: "POST" });
        if (res.ok) {
            showAdminToast("配料/加購項目庫存已更新");
            loadAdminMenu();
        }
    } catch (e) {
        showAdminToast("更新配料庫存失敗");
    }
}

// 6. Analytics & Statistics
async function loadAdminStats() {
    try {
        const res = await fetch("/api/admin/stats");
        if (!res.ok) return;

        const stats = await res.json();
        document.getElementById("statTodayRevenue").textContent = `NT$ ${stats.todayRevenue || 0}`;
        document.getElementById("statTodayOrders").textContent = stats.todayOrdersCount || 0;
        document.getElementById("statAvgOrder").textContent = `NT$ ${Math.round(stats.averageOrderAmount || 0)}`;
        document.getElementById("statPendingCount").textContent = stats.pendingOrdersCount || 0;

        const topList = document.getElementById("statTopItemsList");
        if (topList && stats.topSellingItems) {
            let html = "";
            const maxQty = stats.topSellingItems.length > 0 ? Math.max(...stats.topSellingItems.map(i => i.totalQuantity)) : 1;

            stats.topSellingItems.forEach((item, idx) => {
                const percent = Math.round((item.totalQuantity / maxQty) * 100);
                html += `
                    <div style="margin-bottom:12px;">
                        <div style="display:flex; justify-content:space-between; font-size:13px; font-weight:700; margin-bottom:4px;">
                            <span>#${idx + 1} ${item.itemName}</span>
                            <span>${item.totalQuantity} 份 (NT$ ${item.totalSales})</span>
                        </div>
                        <div style="background:#e2e8f0; border-radius:4px; height:8px; overflow:hidden;">
                            <div style="background:var(--gc-gold); width:${percent}%; height:100%;"></div>
                        </div>
                    </div>
                `;
            });
            topList.innerHTML = html || "<div style='color:var(--admin-muted);'>暫無銷售數據</div>";
        }

    } catch (e) {
        console.error("Stats load failed:", e);
    }
}

// Google Sheets 一鍵複製與開啟 sheets.new
async function copyAndOpenGoogleSheets() {
    showAdminToast("⏳ 正在取得依日期分類的報表資料...");
    try {
        const res = await fetch("/api/admin/export-orders?format=tsv");
        if (!res.ok) {
            showAdminToast("❌ 取得報表失敗，改由下載 CSV 檔案");
            window.location.href = "/api/admin/export-orders";
            return;
        }
        const text = await res.text();
        await navigator.clipboard.writeText(text);

        window.open("https://sheets.new", "_blank");
        showAdminToast("📋 報表已複製到剪貼簿！已為您開啟 Google 試算表，請直接按 Ctrl + V 貼上！");
    } catch (err) {
        console.error("Google sheets copy failed:", err);
        window.location.href = "/api/admin/export-orders";
        showAdminToast("📋 已為您下載 CSV 檔案，可直接上傳至 Google 雲端硬碟開啟！");
    }
}

// 7. Store Settings
async function loadAdminSettings() {
    try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const settings = await res.json();
        adminStoreSettings = settings || {};

        if (document.getElementById("settingStoreName")) document.getElementById("settingStoreName").value = settings.StoreName || "";
        if (document.getElementById("settingBrandSub")) document.getElementById("settingBrandSub").value = settings.BrandSub || "";
        if (document.getElementById("settingPhone")) document.getElementById("settingPhone").value = settings.Phone || "";
        if (document.getElementById("settingAddress")) document.getElementById("settingAddress").value = settings.Address || "";
        if (document.getElementById("settingHours")) document.getElementById("settingHours").value = settings.BusinessHours || "";
        if (document.getElementById("settingAnnouncement")) document.getElementById("settingAnnouncement").value = settings.Announcement || "";
        if (document.getElementById("settingIsOpen")) document.getElementById("settingIsOpen").value = settings.IsOpen || "true";
        if (document.getElementById("settingNoticeDelivery")) document.getElementById("settingNoticeDelivery").value = settings.NoticeDelivery || "";
        if (document.getElementById("settingNoticeContact")) document.getElementById("settingNoticeContact").value = settings.NoticeContact || "";
        if (document.getElementById("settingBankCode")) document.getElementById("settingBankCode").value = settings.BankCode || "";
        if (document.getElementById("settingBankAccount")) document.getElementById("settingBankAccount").value = settings.BankAccount || "";
        if (document.getElementById("settingBankAccountName")) document.getElementById("settingBankAccountName").value = settings.BankAccountName || "";
        if (document.getElementById("settingLinePayUrl")) document.getElementById("settingLinePayUrl").value = settings.LinePayUrl || "line://nv/cameraRoll/single";
        if (document.getElementById("settingLineServiceUrl")) document.getElementById("settingLineServiceUrl").value = settings.LineServiceUrl || "https://line.me/R/ti/p/@260nqbpr";
        if (document.getElementById("settingIgServiceUrl")) document.getElementById("settingIgServiceUrl").value = settings.IgServiceUrl || "https://www.instagram.com/goldencorn_diner/";
        if (document.getElementById("settingAdminPin")) document.getElementById("settingAdminPin").value = settings.AdminPin || "Hawking";
        if (document.getElementById("settingLineChannelAccessToken")) document.getElementById("settingLineChannelAccessToken").value = settings.LineChannelAccessToken || "";
        if (document.getElementById("settingLineAdminUserId")) document.getElementById("settingLineAdminUserId").value = settings.LineAdminUserId || "";
        if (document.getElementById("settingPopupNoticeEnabled")) document.getElementById("settingPopupNoticeEnabled").value = settings.PopupNoticeEnabled || "false";
        if (document.getElementById("settingPopupNoticeTitle")) document.getElementById("settingPopupNoticeTitle").value = settings.PopupNoticeTitle || "🚨 門市臨時公休公告";
        if (document.getElementById("settingPopupNoticeContent")) document.getElementById("settingPopupNoticeContent").value = settings.PopupNoticeContent || "";
        if (document.getElementById("settingSlotAmountLimit")) document.getElementById("settingSlotAmountLimit").value = settings.SlotAmountLimit || "2000";
        if (document.getElementById("settingBusyEstimatedMinutes")) document.getElementById("settingBusyEstimatedMinutes").value = settings.BusyEstimatedMinutes || "45";

        // 光貿電子發票設定
        if (document.getElementById("settingAmegoEnabled")) document.getElementById("settingAmegoEnabled").value = settings.AmegoEnabled || "false";
        if (document.getElementById("settingAmegoSandboxMode")) document.getElementById("settingAmegoSandboxMode").value = settings.AmegoSandboxMode !== undefined ? settings.AmegoSandboxMode : "true";
        if (document.getElementById("settingAmegoUberEatsOnly")) document.getElementById("settingAmegoUberEatsOnly").value = settings.AmegoUberEatsOnly !== undefined ? settings.AmegoUberEatsOnly : "true";
        if (document.getElementById("settingAmegoSellerTaxId")) document.getElementById("settingAmegoSellerTaxId").value = settings.AmegoSellerTaxId || "62053728";
        if (document.getElementById("settingAmegoSellerName")) document.getElementById("settingAmegoSellerName").value = settings.AmegoSellerName || "微倫米有限公司";
        const keyBadge = document.getElementById("amegoAppKeyStatusBadge");
        if (keyBadge) {
            if (settings.AmegoAppKeyConfigured === "true") {
                keyBadge.textContent = "✅ App Key 已安全儲存";
                keyBadge.style.background = "#dcfce7";
                keyBadge.style.color = "#166534";
                keyBadge.style.borderColor = "#86efac";
            } else {
                keyBadge.textContent = "⚠️ 尚未設定正式 App Key";
                keyBadge.style.background = "#fef3c7";
                keyBadge.style.color = "#92400e";
                keyBadge.style.borderColor = "#fde68a";
            }
        }
        updateBusyModeButton(settings.IsBusyMode === "true");
    } catch (e) {
        console.error("Settings load failed:", e);
    }
}

async function saveAmegoSettings() {
    const payload = {
        AmegoEnabled: document.getElementById("settingAmegoEnabled")?.value || "false",
        AmegoSandboxMode: document.getElementById("settingAmegoSandboxMode")?.value || "true",
        AmegoUberEatsOnly: document.getElementById("settingAmegoUberEatsOnly")?.value || "true",
        AmegoSellerTaxId: (document.getElementById("settingAmegoSellerTaxId")?.value || "62053728").trim(),
        AmegoSellerName: (document.getElementById("settingAmegoSellerName")?.value || "微倫米有限公司").trim(),
        AmegoAppKey: (document.getElementById("settingAmegoAppKey")?.value || "").trim()
    };

    try {
        const res = await fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        if (res.ok) {
            const inp = document.getElementById("settingAmegoAppKey");
            if (inp) inp.value = "";
            showAdminToast("🧾 光貿電子發票設定已安全儲存！");
            await loadAdminSettings();
            if (typeof loadAdminOrders === "function") loadAdminOrders();
        } else {
            showAdminToast("❌ 儲存光貿設定失敗");
        }
    } catch (e) {
        showAdminToast("❌ 連線異常");
    }
}

function updateBusyModeButton(isBusy) {
    const btn = document.getElementById("btnBusyModeToggle");
    if (!btn) return;
    if (isBusy) {
        btn.classList.add("active");
        btn.innerHTML = "🔥 廚房爆單中 (+30分)";
        btn.title = "點擊切換恢復正常出餐模式";
    } else {
        btn.classList.remove("active");
        btn.innerHTML = "⚡ 廚房接單：正常 (15-20分)";
        btn.title = "點擊切換為爆單忙碌模式";
    }
}

async function toggleBusyMode() {
    try {
        const res = await fetch("/api/admin/toggle-busy-mode", { method: "POST" });
        if (res.ok) {
            const data = await res.json();
            updateBusyModeButton(data.isBusyMode);
            showAdminToast(data.isBusyMode ? "🔥 已開啟廚房爆單模式（前台等待時間已自動拉長）" : "⚡ 已恢復正常出餐模式");
        } else {
            showAdminToast("切換失敗");
        }
    } catch (e) {
        showAdminToast("連線異常");
    }
}

async function saveCapacitySettings() {
    const limit = document.getElementById("settingSlotAmountLimit")?.value || "2000";
    const mins = document.getElementById("settingBusyEstimatedMinutes")?.value || "45";

    try {
        const res = await fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                SlotAmountLimit: limit,
                BusyEstimatedMinutes: mins
            })
        });

        if (res.ok) {
            showAdminToast("出餐產能與防爆單設定已成功儲存！");
        } else {
            showAdminToast("儲存失敗");
        }
    } catch (e) {
        showAdminToast("連線異常");
    }
}

async function saveAdminSettings() {
    const payload = {
        StoreName: document.getElementById("settingStoreName")?.value || "",
        BrandSub: document.getElementById("settingBrandSub")?.value || "",
        Phone: document.getElementById("settingPhone")?.value || "",
        Address: document.getElementById("settingAddress")?.value || "",
        BusinessHours: document.getElementById("settingHours")?.value || "",
        Announcement: document.getElementById("settingAnnouncement")?.value || "",
        IsOpen: document.getElementById("settingIsOpen")?.value || "true",
        NoticeDelivery: document.getElementById("settingNoticeDelivery")?.value || document.getElementById("cmsNoticeDelivery")?.value || "",
        NoticeContact: document.getElementById("settingNoticeContact")?.value || document.getElementById("cmsNoticeContact")?.value || "",
        BankCode: document.getElementById("settingBankCode")?.value || "",
        BankAccount: document.getElementById("settingBankAccount")?.value || "",
        BankAccountName: document.getElementById("settingBankAccountName")?.value || "",
        LinePayUrl: document.getElementById("settingLinePayUrl")?.value || "line://nv/cameraRoll/single",
        LineServiceUrl: document.getElementById("settingLineServiceUrl")?.value || "https://line.me/R/ti/p/@260nqbpr",
        IgServiceUrl: document.getElementById("settingIgServiceUrl")?.value || "https://www.instagram.com/goldencorn_diner/",
        AdminPin: document.getElementById("settingAdminPin")?.value || "Hawking",
        LineChannelAccessToken: document.getElementById("settingLineChannelAccessToken")?.value?.trim() || undefined,
        LineAdminUserId: document.getElementById("settingLineAdminUserId")?.value?.trim() || undefined,
        PopupNoticeEnabled: document.getElementById("settingPopupNoticeEnabled")?.value || "false",
        PopupNoticeTitle: document.getElementById("settingPopupNoticeTitle")?.value || "🚨 門市臨時公休公告",
        PopupNoticeContent: document.getElementById("settingPopupNoticeContent")?.value || "",
        SlotAmountLimit: document.getElementById("settingSlotAmountLimit")?.value || "3000",
        BusyEstimatedMinutes: document.getElementById("settingBusyEstimatedMinutes")?.value || "30"
    };

    // 移除未填寫的 undefined 欄位，避免覆蓋已設定之 LINE 金鑰
    Object.keys(payload).forEach(key => {
        if (payload[key] === undefined) delete payload[key];
    });

    try {
        const res = await fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            // 雙向同步前台與 CMS 頁面欄位
            if (document.getElementById("cmsNoticeDelivery")) document.getElementById("cmsNoticeDelivery").value = payload.NoticeDelivery;
            if (document.getElementById("cmsNoticeContact")) document.getElementById("cmsNoticeContact").value = payload.NoticeContact;
            showAdminToast("門市基本資訊、營業公告與收款設定已成功儲存！");
        } else {
            showAdminToast("設定儲存失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

async function testLinePushNotification() {
    const btn = document.getElementById("btnTestLinePush");
    const resultBox = document.getElementById("lineTestResult");
    const token = document.getElementById("settingLineChannelAccessToken")?.value?.trim() || "";
    const userId = document.getElementById("settingLineAdminUserId")?.value?.trim() || "";

    if (!userId) {
        alert("請先輸入您的 LINE User ID（以 U 開頭）");
        return;
    }
    if (!token) {
        alert("請先輸入 LINE Channel Access Token");
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = "⏳ 正在發送測試推播...";
    }
    if (resultBox) {
        resultBox.style.display = "none";
    }

    try {
        const res = await fetch("/api/admin/test-line", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token, userId })
        });
        const data = await res.json();

        if (resultBox) {
            resultBox.style.display = "block";
            if (res.ok && data.success) {
                resultBox.style.color = "#16a34a";
                resultBox.innerHTML = "✅ " + data.message;
                showAdminToast("LINE 測試推播發送成功！請查看手機");
            } else {
                resultBox.style.color = "#dc2626";
                resultBox.innerHTML = "❌ 發送失敗：" + (data.message || "未知錯誤");
                showAdminToast("發送失敗，請確認 Token 與 User ID");
            }
        }
    } catch (e) {
        if (resultBox) {
            resultBox.style.display = "block";
            resultBox.style.color = "#dc2626";
            resultBox.innerHTML = "❌ 連線錯誤：" + e.message;
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = "📲 發送 LINE 測試推播到我手機";
        }
    }
}

// 8. Homepage & Portals CMS Settings
async function loadAdminHomepageSettings() {
    try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const s = await res.json();

        // Card 1: Cover
        if (document.getElementById("cmsCoverImageUrl")) document.getElementById("cmsCoverImageUrl").value = s.CoverImageUrl || "/img/cover_poster.png";
        if (document.getElementById("cmsCoverAnnouncementBtnText")) document.getElementById("cmsCoverAnnouncementBtnText").value = s.CoverAnnouncementBtnText || "門市公告與營業資訊";
        if (document.getElementById("cmsCoverSwipeBtnText")) document.getElementById("cmsCoverSwipeBtnText").value = s.CoverSwipeBtnText || "SWIPE FOR MY STORY... ↓";

        // Card 2: Header
        if (document.getElementById("cmsPortalPillTag")) document.getElementById("cmsPortalPillTag").value = s.PortalPillTag || "CHOOSE YOUR ORDER TYPE";
        if (document.getElementById("cmsPortalTitle")) document.getElementById("cmsPortalTitle").value = s.PortalTitle || "選擇您的美味模式";
        if (document.getElementById("cmsPortalSubtitle")) document.getElementById("cmsPortalSubtitle").value = s.PortalSubtitle || "外公的田間貨櫃工作室 · 柴火低溫慢燻 · 慢靈魂料理";
        if (document.getElementById("cmsPortalNoticeBtnText")) document.getElementById("cmsPortalNoticeBtnText").value = s.PortalNoticeBtnText || "[ 門市公告與營業資訊 ]";
        if (document.getElementById("cmsPortalHistoryBtnText")) document.getElementById("cmsPortalHistoryBtnText").value = s.PortalHistoryBtnText || "[ 查詢我的訂單 ]";

        // Card 3: Box A (Menu)
        if (document.getElementById("cmsBoxABadge")) document.getElementById("cmsBoxABadge").value = s.BoxABadge || "[ 靈魂美式餐點 · 預約外帶 ]";
        if (document.getElementById("cmsBoxAIcon")) document.getElementById("cmsBoxAIcon").value = s.BoxAIcon || "/img/box_b_icon.jpg";
        if (document.getElementById("cmsBoxATitle")) document.getElementById("cmsBoxATitle").value = s.BoxATitle || "A. 門市菜單";
        if (document.getElementById("cmsBoxASubtitle")) document.getElementById("cmsBoxASubtitle").value = s.BoxASubtitle || "DINER MENU & ORDERING";
        if (document.getElementById("cmsBoxADesc")) document.getElementById("cmsBoxADesc").value = s.BoxADesc || "個人獨享或雙人經典美式餐盤！自由搭配主餐肉類、美式配菜與自選澱粉。";
        if (document.getElementById("cmsBoxABullets")) document.getElementById("cmsBoxABullets").value = s.BoxABullets || "德州燻烤牛胸肉/克里奧雞\n美式奶油玉米/蘋果捲心菜\n*線上預約取餐時間、Line Pay快速結帳";
        if (document.getElementById("cmsBoxABtnText")) document.getElementById("cmsBoxABtnText").value = s.BoxABtnText || "進入線上點餐";
        if (document.getElementById("cmsBoxALink")) document.getElementById("cmsBoxALink").value = s.BoxALink || "/menu.html";

        // Card 4: Box B (Party Box)
        if (document.getElementById("cmsBoxBBadge")) document.getElementById("cmsBoxBBadge").value = s.BoxBBadge || "[ 團體聚會 · 露營野餐 · 預約外燴 ]";
        if (document.getElementById("cmsBoxBIcon")) document.getElementById("cmsBoxBIcon").value = s.BoxBIcon || "/img/box_a_icon.jpg";
        if (document.getElementById("cmsBoxBTitle")) document.getElementById("cmsBoxBTitle").value = s.BoxBTitle || "B. 派對餐盒";
        if (document.getElementById("cmsBoxBSubtitle")) document.getElementById("cmsBoxBSubtitle").value = s.BoxBSubtitle || "PARTY BOX & CATERING";
        if (document.getElementById("cmsBoxBDesc")) document.getElementById("cmsBoxBDesc").value = s.BoxBDesc || "專為露營野餐、朋友聚會、公司下午茶與派對打造的大份量美式分享盛宴！";
        if (document.getElementById("cmsBoxBBullets")) document.getElementById("cmsBoxBBullets").value = s.BoxBBullets || "燻烤肉拼盤/美式炸物\n黃金玉米肋條/嫩葉沙拉\n玉米布丁麵包/布朗尼\n手工獨門醬料\n*一對一客製化諮詢100%享受";
        if (document.getElementById("cmsBoxBBtnText")) document.getElementById("cmsBoxBBtnText").value = s.BoxBBtnText || "探索派對餐盒";
        if (document.getElementById("cmsBoxBLink")) document.getElementById("cmsBoxBLink").value = s.BoxBLink || "/party.html";

        // Card 5: Story
        if (document.getElementById("cmsStoryQuote")) document.getElementById("cmsStoryQuote").value = s.StoryQuote || "「世界太快，我們在田裡為你製造一點慢靈魂。」";
        if (document.getElementById("cmsStoryAuthor")) document.getElementById("cmsStoryAuthor").value = s.StoryAuthor || "STAY GOLDEN · 慢靈魂製造所 · STAY HUNGRY";

        // Card 6: Notice Modal
        if (document.getElementById("cmsNoticeDelivery")) document.getElementById("cmsNoticeDelivery").value = s.NoticeDelivery || "• 本店餐點皆為低溫慢火柴燻，建議提前預約以確保肉品庫存。\n• 外送服務：以 LALAMOVE 平台配送（例如 7.5 公里機車外送約 140 元）。\n• 試營運優惠：消費滿 $600 免運！";
        if (document.getElementById("cmsNoticeContact")) document.getElementById("cmsNoticeContact").value = s.NoticeContact || "企業商務套餐、下午茶點心團購、野餐派對包，請私訊 IG 粉專由主廚一對一服務：\n📸 IG: @goldencorn_diner\n📞 電話: 0910-237-105";

        // Party Box (party.html)
        if (document.getElementById("cmsPartyHeroBadge")) document.getElementById("cmsPartyHeroBadge").value = s.PartyHeroBadge || "PARTY BOX & CATERING";
        if (document.getElementById("cmsPartyHeroTitle")) document.getElementById("cmsPartyHeroTitle").value = s.PartyHeroTitle || "美式煙燻派對餐盒";
        if (document.getElementById("cmsPartyHeroSubtitle")) document.getElementById("cmsPartyHeroSubtitle").value = s.PartyHeroSubtitle || "露營野餐 · 朋友歡聚 · 企業團訂 · 生日派對的大份量美式靈魂盛宴！";
        if (document.getElementById("cmsPartyHeroTags")) document.getElementById("cmsPartyHeroTags").value = s.PartyHeroTags || "原木柴燒慢燻 | 美式靈魂炸物 | 招牌黃金玉米";
        if (document.getElementById("cmsPartyNoticeTitle")) document.getElementById("cmsPartyNoticeTitle").value = s.PartyNoticeTitle || "【派對餐盒預訂須知】";
        if (document.getElementById("cmsPartyNoticeText")) document.getElementById("cmsPartyNoticeText").value = s.PartyNoticeText || "前 2~3 天 預訂，讓主廚有充裕時間備料與長時間慢火煙燻。目前線上菜單自選功能籌備中，歡迎直接透過 IG 或電話與主廚預訂！";

        if (document.getElementById("cmsPartySet1Label")) document.getElementById("cmsPartySet1Label").value = s.PartySet1Label || "組合 1";
        if (document.getElementById("cmsPartySet1Badge")) document.getElementById("cmsPartySet1Badge").value = s.PartySet1Badge || "BBQ COMBO人氣首選 4~6人";
        if (document.getElementById("cmsPartySet1Portion")) document.getElementById("cmsPartySet1Portion").value = s.PartySet1Portion || "大份量肉品拼盤";
        if (document.getElementById("cmsPartySet1Title")) document.getElementById("cmsPartySet1Title").value = s.PartySet1Title || "德州慢燻狂歡肉品盛宴盒";
        if (document.getElementById("cmsPartySet1Subtitle")) document.getElementById("cmsPartySet1Subtitle").value = s.PartySet1Subtitle || "Texas Smoked BBQ Carnivore Feast";
        if (document.getElementById("cmsPartySet1Desc")) document.getElementById("cmsPartySet1Desc").value = s.PartySet1Desc || "肉食愛好者的終極救贖！一次品嚐三種經典低溫煙燻肉品。";
        if (document.getElementById("cmsPartySet1Items")) document.getElementById("cmsPartySet1Items").value = s.PartySet1Items || "待建製";

        if (document.getElementById("cmsPartySet2Label")) document.getElementById("cmsPartySet2Label").value = s.PartySet2Label || "組合 2";
        if (document.getElementById("cmsPartySet2Badge")) document.getElementById("cmsPartySet2Badge").value = s.PartySet2Badge || "HIGH PARTY聚會必點 6~12人";
        if (document.getElementById("cmsPartySet2Portion")) document.getElementById("cmsPartySet2Portion").value = s.PartySet2Portion || "美式炸物 & 燒烤玉米";
        if (document.getElementById("cmsPartySet2Title")) document.getElementById("cmsPartySet2Title").value = s.PartySet2Title || "美式靈魂 & 黃金玉米歡聚組";
        if (document.getElementById("cmsPartySet2Subtitle")) document.getElementById("cmsPartySet2Subtitle").value = s.PartySet2Subtitle || "Soul Fried Chicken & Corn Ribs Box";
        if (document.getElementById("cmsPartySet2Desc")) document.getElementById("cmsPartySet2Desc").value = s.PartySet2Desc || "美式靈魂炸物，搭配超人氣炭烤玉米肋排。";
        if (document.getElementById("cmsPartySet2Items")) document.getElementById("cmsPartySet2Items").value = s.PartySet2Items || "待建製";

        if (document.getElementById("cmsPartySet3Label")) document.getElementById("cmsPartySet3Label").value = s.PartySet3Label || "組合 3";
        if (document.getElementById("cmsPartySet3Badge")) document.getElementById("cmsPartySet3Badge").value = s.PartySet3Badge || "戶外露營神器";
        if (document.getElementById("cmsPartySet3Portion")) document.getElementById("cmsPartySet3Portion").value = s.PartySet3Portion || "真空封裝 即開即享";
        if (document.getElementById("cmsPartySet3Title")) document.getElementById("cmsPartySet3Title").value = s.PartySet3Title || "露營野餐低溫真空即享組";
        if (document.getElementById("cmsPartySet3Subtitle")) document.getElementById("cmsPartySet3Subtitle").value = s.PartySet3Subtitle || "Outdoor Camping Ready-to-Heat Pack";
        if (document.getElementById("cmsPartySet3Desc")) document.getElementById("cmsPartySet3Desc").value = s.PartySet3Desc || "主廚已煙燻熟成並低溫真空封裝。隔水加熱即可享受大師級烤肉！";
        if (document.getElementById("cmsPartySet3Items")) document.getElementById("cmsPartySet3Items").value = s.PartySet3Items || "待建製";

        if (document.getElementById("cmsPartyInquiryTitle")) document.getElementById("cmsPartyInquiryTitle").value = s.PartyInquiryTitle || "預約與客製化洽詢";
        if (document.getElementById("cmsPartyInquiryDesc")) document.getElementById("cmsPartyInquiryDesc").value = s.PartyInquiryDesc || "不論是家庭聚餐、朋友露營、公司慶生或大型活動外燴，主廚皆可為您量身規劃份量與菜色組合！";
        if (document.getElementById("cmsPartyInquiryIgText")) document.getElementById("cmsPartyInquiryIgText").value = s.PartyInquiryIgText || "私訊 IG 預約：@goldencorn_diner";
        if (document.getElementById("cmsPartyInquiryIgLink")) document.getElementById("cmsPartyInquiryIgLink").value = s.PartyInquiryIgLink || "https://www.instagram.com/goldencorn_diner/";
        if (document.getElementById("cmsPartyInquiryPhoneText")) document.getElementById("cmsPartyInquiryPhoneText").value = s.PartyInquiryPhoneText || "電話洽詢：0910-237-105";
        if (document.getElementById("cmsPartyInquiryPhoneLink")) document.getElementById("cmsPartyInquiryPhoneLink").value = s.PartyInquiryPhoneLink || "tel:0910237105";

        updateImgPreview('cmsCoverImageUrl', 'coverImgPreview');
        updateIconPreview('cmsBoxAIcon', 'boxAIconPreview');
        updateIconPreview('cmsBoxBIcon', 'boxBIconPreview');

    } catch (e) {
        console.error("Homepage settings load failed:", e);
    }
}

function handleImageUpload(e, targetInputId, previewId) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(evt) {
        const base64 = evt.target.result;
        const input = document.getElementById(targetInputId);
        if (input) input.value = base64;
        const preview = document.getElementById(previewId);
        if (preview) {
            if (preview.tagName === 'IMG') {
                preview.src = base64;
                preview.style.display = "inline-block";
            } else {
                preview.innerHTML = `<img src="${base64}" style="max-height:48px; border-radius:6px;">`;
            }
        }
        showAdminToast("📷 照片已選取！請記得點擊最下方【儲存設定】按鈕");
    };
    reader.readAsDataURL(file);
}

function updateImgPreview(inputId, previewImgId) {
    const val = document.getElementById(inputId)?.value || "/img/cover_poster.png";
    const p = document.getElementById(previewImgId);
    if (p) p.src = val;
}

function updateIconPreview(inputId, previewId) {
    const val = (document.getElementById(inputId)?.value || "").trim();
    const p = document.getElementById(previewId);
    if (!p) return;
    if (val.startsWith("http://") || val.startsWith("https://") || val.startsWith("/") || val.startsWith("data:image")) {
        p.innerHTML = `<img src="${val}" style="max-height:48px; border-radius:6px;">`;
    } else {
        p.textContent = val || "🍱";
    }
}

async function saveAdminHomepageSettings() {
    const payload = {
        CoverImageUrl: document.getElementById("cmsCoverImageUrl")?.value || "/img/cover_poster.png",
        CoverAnnouncementBtnText: document.getElementById("cmsCoverAnnouncementBtnText")?.value || "門市公告資訊",
        CoverSwipeBtnText: document.getElementById("cmsCoverSwipeBtnText")?.value || "SWIPE FOR MY STORY... →",

        PortalPillTag: document.getElementById("cmsPortalPillTag")?.value || "CHOOSE YOUR ORDER TYPE",
        PortalTitle: document.getElementById("cmsPortalTitle")?.value || "選擇您的美味模式",
        PortalSubtitle: document.getElementById("cmsPortalSubtitle")?.value || "外公的田間貨櫃工作室 · 柴火低溫慢燻 · 慢靈魂料理",
        PortalNoticeBtnText: document.getElementById("cmsPortalNoticeBtnText")?.value || "📢 門市公告與營業資訊",
        PortalHistoryBtnText: document.getElementById("cmsPortalHistoryBtnText")?.value || "📱 查詢我的訂單",

        BoxABadge: document.getElementById("cmsBoxABadge")?.value || "",
        BoxAIcon: document.getElementById("cmsBoxAIcon")?.value || "🌽",
        BoxATitle: document.getElementById("cmsBoxATitle")?.value || "",
        BoxASubtitle: document.getElementById("cmsBoxASubtitle")?.value || "",
        BoxADesc: document.getElementById("cmsBoxADesc")?.value || "",
        BoxABullets: document.getElementById("cmsBoxABullets")?.value || "",
        BoxABtnText: document.getElementById("cmsBoxABtnText")?.value || "",
        BoxALink: document.getElementById("cmsBoxALink")?.value || "/menu.html",

        BoxBBadge: document.getElementById("cmsBoxBBadge")?.value || "",
        BoxBIcon: document.getElementById("cmsBoxBIcon")?.value || "🍱",
        BoxBTitle: document.getElementById("cmsBoxBTitle")?.value || "",
        BoxBSubtitle: document.getElementById("cmsBoxBSubtitle")?.value || "",
        BoxBDesc: document.getElementById("cmsBoxBDesc")?.value || "",
        BoxBBullets: document.getElementById("cmsBoxBBullets")?.value || "",
        BoxBBtnText: document.getElementById("cmsBoxBBtnText")?.value || "",
        BoxBLink: document.getElementById("cmsBoxBLink")?.value || "/party.html",

        StoryQuote: document.getElementById("cmsStoryQuote")?.value || "",
        StoryAuthor: document.getElementById("cmsStoryAuthor")?.value || "",

        NoticeDelivery: document.getElementById("cmsNoticeDelivery")?.value || "",
        NoticeContact: document.getElementById("cmsNoticeContact")?.value || "",

        // Party Box Settings
        PartyHeroBadge: document.getElementById("cmsPartyHeroBadge")?.value || "",
        PartyHeroTitle: document.getElementById("cmsPartyHeroTitle")?.value || "",
        PartyHeroSubtitle: document.getElementById("cmsPartyHeroSubtitle")?.value || "",
        PartyHeroTags: document.getElementById("cmsPartyHeroTags")?.value || "",
        PartyNoticeTitle: document.getElementById("cmsPartyNoticeTitle")?.value || "",
        PartyNoticeText: document.getElementById("cmsPartyNoticeText")?.value || "",

        PartySet1Label: document.getElementById("cmsPartySet1Label")?.value || "",
        PartySet1Badge: document.getElementById("cmsPartySet1Badge")?.value || "",
        PartySet1Portion: document.getElementById("cmsPartySet1Portion")?.value || "",
        PartySet1Title: document.getElementById("cmsPartySet1Title")?.value || "",
        PartySet1Subtitle: document.getElementById("cmsPartySet1Subtitle")?.value || "",
        PartySet1Desc: document.getElementById("cmsPartySet1Desc")?.value || "",
        PartySet1Items: document.getElementById("cmsPartySet1Items")?.value || "",

        PartySet2Label: document.getElementById("cmsPartySet2Label")?.value || "",
        PartySet2Badge: document.getElementById("cmsPartySet2Badge")?.value || "",
        PartySet2Portion: document.getElementById("cmsPartySet2Portion")?.value || "",
        PartySet2Title: document.getElementById("cmsPartySet2Title")?.value || "",
        PartySet2Subtitle: document.getElementById("cmsPartySet2Subtitle")?.value || "",
        PartySet2Desc: document.getElementById("cmsPartySet2Desc")?.value || "",
        PartySet2Items: document.getElementById("cmsPartySet2Items")?.value || "",

        PartySet3Label: document.getElementById("cmsPartySet3Label")?.value || "",
        PartySet3Badge: document.getElementById("cmsPartySet3Badge")?.value || "",
        PartySet3Portion: document.getElementById("cmsPartySet3Portion")?.value || "",
        PartySet3Title: document.getElementById("cmsPartySet3Title")?.value || "",
        PartySet3Subtitle: document.getElementById("cmsPartySet3Subtitle")?.value || "",
        PartySet3Desc: document.getElementById("cmsPartySet3Desc")?.value || "",
        PartySet3Items: document.getElementById("cmsPartySet3Items")?.value || "",

        PartyInquiryTitle: document.getElementById("cmsPartyInquiryTitle")?.value || "",
        PartyInquiryDesc: document.getElementById("cmsPartyInquiryDesc")?.value || "",
        PartyInquiryIgText: document.getElementById("cmsPartyInquiryIgText")?.value || "",
        PartyInquiryIgLink: document.getElementById("cmsPartyInquiryIgLink")?.value || "",
        PartyInquiryPhoneText: document.getElementById("cmsPartyInquiryPhoneText")?.value || "",
        PartyInquiryPhoneLink: document.getElementById("cmsPartyInquiryPhoneLink")?.value || ""
    };

    try {
        const res = await fetch("/api/settings", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (res.ok) {
            if (document.getElementById("settingNoticeDelivery")) document.getElementById("settingNoticeDelivery").value = payload.NoticeDelivery;
            if (document.getElementById("settingNoticeContact")) document.getElementById("settingNoticeContact").value = payload.NoticeContact;
            showAdminToast("✅ 首頁與派對餐盒所有文案設定已成功儲存！");
        } else {
            showAdminToast("設定儲存失敗");
        }
    } catch (e) {
        showAdminToast("連線失敗");
    }
}

// Toast Helper
function showAdminToast(msg) {
    const toast = document.getElementById("adminToast");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    setTimeout(() => {
        toast.classList.remove("show");
    }, 2800);
}
