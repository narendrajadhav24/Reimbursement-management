// ============================================================
//  ReimburseIO — Full Application Logic
//  Features: RBAC, Multi-step wizard, OCR simulation, Mileage
//  calculator, Policy validation, Duplicate detection,
//  Currency conversion, Analytics charts, CSV export,
//  Rejection modal, Receipt preview, Notifications
// ============================================================

// ── SESSION AUTH GUARD ────────────────────────────────────
// Redirect to login if no session, otherwise pre-set role
(function enforceAuth() {
    const role = sessionStorage.getItem('reimburse_role');
    if (!role) {
        // Not logged in — go to login page
        window.location.replace('login.html');
    }
})();

// ── CONSTANTS & POLICY CONFIG ─────────────────────────────
const BASE_CURRENCY = 'USD';
const MILEAGE_RATE = { miles: 0.67, km: 0.42 };

const POLICY = {
    Food:     { limit: 75,  receiptThreshold: 25,  label: 'Food & Dining' },
    Travel:   { limit: 500, receiptThreshold: 0,   label: 'Travel & Transport' },
    Mileage:  { limit: 335, receiptThreshold: 0,   label: 'Mileage' }, // 500 mi max
    Hotel:    { limit: 200, receiptThreshold: 0,   label: 'Hotel' },
    Supplies: { limit: 150, receiptThreshold: 1,   label: 'Office Supplies' },
    Other:    { limit: 50,  receiptThreshold: 0,   label: 'Other' },
};

const USERS = {
    employee: { id: 1, name: 'Sarah Chen',       role: 'employee', avatar: 'S', managerId: 2 },
    manager:  { id: 2, name: 'Alex Rivera',      role: 'manager',  avatar: 'A' },
    finance:  { id: 3, name: 'Jordan Lee',       role: 'finance',  avatar: 'J' },
};

// ── STATE ─────────────────────────────────────────────────
let currentUser   = USERS.employee;
let exchangeRates = { USD:1, EUR:0.92, INR:83.0, GBP:0.79, CAD:1.36, AUD:1.52, JPY:149.5, SGD:1.34 };
let pendingRejectId = null;
let wizardStep    = 1;
let receiptDataURL = null;
let charts        = {};

// ── DEFAULT DATA ──────────────────────────────────────────
const DEFAULT_EXPENSES = [
    { id:101, desc:'Client Dinner',       date:'2025-10-09', category:'Food',     paidBy:'Company Card', remarks:'With XYZ Corp',   amount:65,  currency:'USD', status:'Approved',         owner:'Sarah Chen', ownerId:1, receiptData:null, rejectionReason:'' },
    { id:102, desc:'Flight to NYC',       date:'2025-11-12', category:'Travel',   paidBy:'Employee',     remarks:'Quarterly meet',  amount:450, currency:'USD', status:'Waiting Approval', owner:'Sarah Chen', ownerId:1, receiptData:null, rejectionReason:'' },
    { id:103, desc:'Office Stationery',   date:'2025-12-01', category:'Supplies', paidBy:'Employee',     remarks:'Pens, notebooks', amount:42,  currency:'EUR', status:'Draft',            owner:'Sarah Chen', ownerId:1, receiptData:null, rejectionReason:'' },
    { id:104, desc:'Team Lunch',          date:'2025-12-14', category:'Food',     paidBy:'Company Card', remarks:'7 people',        amount:210, currency:'USD', status:'Waiting Approval', owner:'Sarah Chen', ownerId:1, receiptData:null, rejectionReason:'' },
    { id:105, desc:'Mumbai Business Trip',date:'2025-11-20', category:'Travel',   paidBy:'Employee',     remarks:'Sales meeting',   amount:8200,currency:'INR', status:'Approved',         owner:'Alex Rivera',ownerId:2, receiptData:null, rejectionReason:'' },
    { id:106, desc:'Cab to Airport',      date:'2025-12-18', category:'Travel',   paidBy:'Employee',     remarks:'',                amount:45,  currency:'USD', status:'Approved',         owner:'Jordan Lee', ownerId:3, receiptData:null, rejectionReason:'' },
    { id:107, desc:'Hotel – London',      date:'2026-01-05', category:'Hotel',    paidBy:'Company Card', remarks:'2 nights',        amount:380, currency:'GBP', status:'Waiting Approval', owner:'Alex Rivera',ownerId:2, receiptData:null, rejectionReason:'' },
    { id:108, desc:'Mileage – Site Visit',date:'2026-01-10', category:'Mileage',  paidBy:'Employee',     remarks:'120 miles',       amount:80,  currency:'USD', status:'Approved',         owner:'Sarah Chen', ownerId:1, receiptData:null, rejectionReason:'' },
];

// ── STORAGE ───────────────────────────────────────────────
function initStore() {
    if (!localStorage.getItem('reimburse_expenses')) {
        localStorage.setItem('reimburse_expenses', JSON.stringify(DEFAULT_EXPENSES));
    }
}
function getExpenses() { return JSON.parse(localStorage.getItem('reimburse_expenses') || '[]'); }
function saveExpenses(arr) { localStorage.setItem('reimburse_expenses', JSON.stringify(arr)); }

// ── EXCHANGE RATES ────────────────────────────────────────
async function fetchExchangeRates() {
    try {
        const res = await fetch(`https://open.er-api.com/v6/latest/${BASE_CURRENCY}`);
        const data = await res.json();
        if (data && data.rates) exchangeRates = { ...exchangeRates, ...data.rates };
    } catch(e) { /* use defaults */ }
}

function toUSD(amount, currency) {
    const rate = exchangeRates[currency] || 1;
    return amount / rate;
}

function fmtUSD(val) { return '$' + val.toFixed(2); }

// ── POLICY CHECKER ────────────────────────────────────────
function checkPolicy(expense) {
    const cat   = expense.category;
    const usd   = toUSD(expense.amount, expense.currency);
    const rule  = POLICY[cat];
    if (!rule) return { ok: true, msg: '' };
    if (usd > rule.limit) {
        return { ok: false, exceed: true, msg: `⚠️ Exceeds ${cat} limit of $${rule.limit} (submitted: ${fmtUSD(usd)} USD)` };
    }
    return { ok: true, msg: '✓ Within policy' };
}

// ── DUPLICATE DETECTOR ────────────────────────────────────
function checkDuplicate(candidate) {
    const expenses = getExpenses();
    return expenses.find(e =>
        e.id !== candidate.id &&
        e.ownerId === candidate.ownerId &&
        e.category === candidate.category &&
        e.date === candidate.date &&
        Math.abs(e.amount - candidate.amount) < 0.01 &&
        e.currency === candidate.currency
    );
}

// ── UI CONTROLLER ─────────────────────────────────────────
const UI = {
    switchView(viewId) {
        document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
        document.getElementById(viewId).classList.add('active');
        document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
        const activeNav = document.querySelector(`.nav-item[data-target="${viewId}"]`);
        if (activeNav) activeNav.classList.add('active');

        if (viewId === 'dashboard-view')  renderDashboard();
        if (viewId === 'approvals-view')  renderApprovals();
        if (viewId === 'analytics-view')  renderAnalytics();
        if (viewId === 'new-claim-view')  resetWizard();
    },

    getStatusBadge(status) {
        const map = { 'Draft':'draft','Waiting Approval':'submitted','Approved':'approved','Rejected':'rejected','Paid':'paid' };
        return `<span class="status-badge ${map[status]||'draft'}">${status}</span>`;
    },

    showToast(msg, type='success') {
        const c = document.getElementById('toast-container');
        const t = document.createElement('div');
        t.className = `toast ${type}`;
        t.textContent = msg;
        c.appendChild(t);
        setTimeout(() => t.style.opacity = '0', 2500);
        setTimeout(() => t.remove(), 2900);
    },

    updateSidebarUser() {
        document.getElementById('sidebar-name').textContent  = currentUser.name;
        document.getElementById('sidebar-role').textContent  = currentUser.role.charAt(0).toUpperCase() + currentUser.role.slice(1);
        document.getElementById('sidebar-avatar').textContent = currentUser.avatar;
    }
};

// ── DASHBOARD RENDER ──────────────────────────────────────
function renderDashboard() {
    const all = getExpenses();
    const mine = currentUser.role === 'employee' ? all.filter(e => e.ownerId === currentUser.id) : all;

    // Stats
    const pending  = mine.filter(e => e.status === 'Waiting Approval').length;
    const approved = mine.filter(e => e.status === 'Approved').length;
    const totalUSD = mine.reduce((s,e) => s + toUSD(e.amount, e.currency), 0);

    document.getElementById('stat-total-claims').textContent = mine.length;
    document.getElementById('stat-pending').textContent      = pending;
    document.getElementById('stat-approved').textContent     = approved;
    document.getElementById('stat-total-usd').textContent    = fmtUSD(totalUSD);

    renderTable(mine);
}

function renderTable(expenses) {
    const tbody = document.getElementById('employee-table-body');
    const search   = (document.getElementById('search-input')?.value || '').toLowerCase();
    const statusF  = document.getElementById('filter-status')?.value || '';
    const catF     = document.getElementById('filter-category')?.value || '';

    let filtered = expenses.filter(e => {
        const matchSearch = !search || e.desc.toLowerCase().includes(search) || e.category.toLowerCase().includes(search);
        const matchStatus = !statusF || e.status === statusF;
        const matchCat    = !catF    || e.category === catF;
        return matchSearch && matchStatus && matchCat;
    });

    const empty = document.getElementById('empty-state');
    if (filtered.length === 0) {
        tbody.innerHTML = '';
        if (empty) empty.style.display = 'block';
        return;
    }
    if (empty) empty.style.display = 'none';

    tbody.innerHTML = filtered.map(e => {
        const usd = toUSD(e.amount, e.currency);
        const policy = checkPolicy(e);
        const receiptBtn = e.receiptData
            ? `<button class="receipt-btn" onclick="viewReceipt(${e.id})">👁 View</button>`
            : `<span class="no-receipt">—</span>`;
        const canDelete = (e.status === 'Draft') && (e.ownerId === currentUser.id);
        const deleteBtn = canDelete ? `<button class="btn btn-sm" style="color:var(--danger);background:none;border:1px solid #fca5a5;padding:4px 8px;" onclick="deleteExpense(${e.id})">Delete</button>` : '';
        const policyFlag = policy.ok ? `<span class="flag-ok">✓ OK</span>` : `<span class="flag-exceed">⚠ Limit</span>`;

        return `<tr>
            <td><strong>${e.desc}</strong>${e.rejectionReason ? `<br><small style="color:var(--danger)">Reason: ${e.rejectionReason}</small>` : ''}</td>
            <td>${e.date}</td>
            <td>${e.category}</td>
            <td>${e.paidBy}</td>
            <td>${e.amount} ${e.currency}</td>
            <td><strong>${fmtUSD(usd)}</strong></td>
            <td>${UI.getStatusBadge(e.status)}</td>
            <td>${receiptBtn}</td>
            <td>${deleteBtn}</td>
        </tr>`;
    }).join('');
}

// ── MANAGER APPROVALS RENDER ──────────────────────────────
function renderApprovals() {
    const all = getExpenses();
    const statusFilter = document.getElementById('mgr-filter-status')?.value ?? 'Waiting Approval';
    const list = statusFilter ? all.filter(e => e.status === statusFilter) : all;

    // Stats
    const pending  = all.filter(e => e.status === 'Waiting Approval').length;
    const approved = all.filter(e => e.status === 'Approved').length;
    const rejected = all.filter(e => e.status === 'Rejected').length;
    const totalApp = all.filter(e => e.status === 'Approved').reduce((s,e) => s + toUSD(e.amount,e.currency),0);

    set('mgr-stat-pending', pending);
    set('mgr-stat-approved', approved);
    set('mgr-stat-rejected', rejected);
    set('mgr-stat-total-usd', fmtUSD(totalApp));
    set('pending-count-badge', `${pending} Pending`);

    const badge = document.getElementById('nav-approvals-badge');
    if (badge) { badge.textContent = pending; badge.style.display = pending > 0 ? 'inline-block' : 'none'; }

    const tbody = document.getElementById('manager-table-body');
    if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:var(--text-muted);padding:2rem;">No claims in this category.</td></tr>`;
        return;
    }

    tbody.innerHTML = list.map(e => {
        const usd    = toUSD(e.amount, e.currency);
        const policy = checkPolicy(e);
        const flagHtml = policy.ok
            ? `<span class="flag-ok">✓ OK</span>`
            : `<span class="flag-exceed" title="${policy.msg}">⚠ Exceeds</span>`;
        const receiptBtn = e.receiptData
            ? `<button class="receipt-btn" onclick="viewReceipt(${e.id})">👁 View</button>`
            : `<span class="no-receipt">None</span>`;
        const isPending = e.status === 'Waiting Approval';
        const actions = isPending
            ? `<button class="btn btn-sm btn-success" onclick="processApproval(${e.id},'Approved')">✓ Approve</button>
               <button class="btn btn-sm btn-danger"  onclick="openRejectModal(${e.id})">✕ Reject</button>`
            : (e.status === 'Approved'
                ? `<button class="btn btn-sm btn-warning" onclick="markPaid(${e.id})">Mark Paid</button>`
                : `<span style="color:var(--text-muted);font-size:0.8rem;">Processed</span>`);

        return `<tr>
            <td><strong>${e.desc}</strong></td>
            <td>${e.owner}</td>
            <td>${e.category}</td>
            <td>${e.date}</td>
            <td>${e.amount} ${e.currency}</td>
            <td><strong>${fmtUSD(usd)}</strong></td>
            <td>${flagHtml}</td>
            <td>${receiptBtn}</td>
            <td>${UI.getStatusBadge(e.status)}</td>
            <td style="display:flex;gap:6px;flex-wrap:wrap;">${actions}</td>
        </tr>`;
    }).join('');
}

// ── APPROVAL ACTIONS ──────────────────────────────────────
function processApproval(id, newStatus) {
    const expenses = getExpenses();
    const exp = expenses.find(e => e.id === id);
    if (!exp) return;
    exp.status = newStatus;
    saveExpenses(expenses);
    renderApprovals();
    UI.showToast(`Claim ${newStatus}!`, newStatus === 'Approved' ? 'success' : 'error');
}

function openRejectModal(id) {
    pendingRejectId = id;
    document.getElementById('reject-reason').value = '';
    document.getElementById('reject-modal').style.display = 'flex';
}

function confirmReject() {
    const reason = document.getElementById('reject-reason').value.trim();
    if (!reason) { UI.showToast('Please enter a rejection reason.','error'); return; }
    const expenses = getExpenses();
    const exp = expenses.find(e => e.id === pendingRejectId);
    if (exp) {
        exp.status = 'Rejected';
        exp.rejectionReason = reason;
        saveExpenses(expenses);
        renderApprovals();
        UI.showToast('Claim Rejected.','error');
    }
    document.getElementById('reject-modal').style.display = 'none';
    pendingRejectId = null;
}

function markPaid(id) {
    const expenses = getExpenses();
    const exp = expenses.find(e => e.id === id);
    if (exp) { exp.status = 'Paid'; saveExpenses(expenses); renderApprovals(); UI.showToast('Marked as Paid! 💸','success'); }
}

function deleteExpense(id) {
    if (!confirm('Delete this draft claim?')) return;
    saveExpenses(getExpenses().filter(e => e.id !== id));
    renderDashboard();
    UI.showToast('Draft deleted.','warning');
}

// ── RECEIPT ───────────────────────────────────────────────
function viewReceipt(id) {
    const exp = getExpenses().find(e => e.id === id);
    if (!exp || !exp.receiptData) { UI.showToast('No receipt attached.','warning'); return; }
    const body = document.getElementById('receipt-modal-body');
    body.innerHTML = exp.receiptData.startsWith('data:image')
        ? `<img src="${exp.receiptData}" style="max-width:100%;max-height:400px;border-radius:8px;">`
        : `<p>PDF receipt attached — <a href="${exp.receiptData}" download="receipt.pdf">Download</a></p>`;
    document.getElementById('receipt-modal').style.display = 'flex';
}

// ── WIZARD LOGIC ──────────────────────────────────────────
function resetWizard() {
    wizardStep    = 1;
    receiptDataURL = null;
    document.getElementById('wizard-step-1').style.display = '';
    document.getElementById('wizard-step-2').style.display = 'none';
    document.getElementById('wizard-step-3').style.display = 'none';
    document.getElementById('expense-form') && document.getElementById('expense-form').reset?.();
    document.getElementById('expense-desc').value   = '';
    document.getElementById('expense-date').value   = '';
    document.getElementById('expense-category').value = '';
    document.getElementById('expense-amount').value = '';
    document.getElementById('expense-remarks').value = '';
    document.getElementById('policy-warning-inline').style.display = 'none';
    document.getElementById('usd-conversion-preview').style.display = 'none';
    document.getElementById('receipt-placeholder').style.display = '';
    document.getElementById('receipt-preview').style.display = 'none';
    document.getElementById('ocr-result-card').style.display = 'none';
    document.getElementById('mileage-section').style.display = 'none';
    document.getElementById('duplicate-check-area').style.display = 'none';
    updateWizardSteps(1);
}

function updateWizardSteps(active) {
    document.querySelectorAll('.wstep').forEach(s => {
        const n = parseInt(s.dataset.step);
        s.classList.toggle('active', n === active);
        s.classList.toggle('done', n < active);
    });
}

function goToStep(step) {
    [1,2,3].forEach(n => {
        document.getElementById(`wizard-step-${n}`).style.display = n === step ? '' : 'none';
    });
    wizardStep = step;
    updateWizardSteps(step);
}

function validateStep1() {
    const desc     = document.getElementById('expense-desc').value.trim();
    const date     = document.getElementById('expense-date').value;
    const category = document.getElementById('expense-category').value;
    const amount   = parseFloat(document.getElementById('expense-amount').value);
    if (!desc || !date || !category || !amount || amount <= 0) {
        UI.showToast('Please fill all required fields.','error');
        return false;
    }
    return true;
}

// ── POLICY CHECK UI ───────────────────────────────────────
function liveCheckPolicy() {
    const amount   = parseFloat(document.getElementById('expense-amount').value);
    const currency = document.getElementById('expense-currency').value;
    const category = document.getElementById('expense-category').value;
    const warnEl   = document.getElementById('policy-warning-inline');
    const prevEl   = document.getElementById('usd-conversion-preview');

    if (amount && currency && currency !== 'USD') {
        const usd = toUSD(amount, currency);
        prevEl.textContent = `≈ ${fmtUSD(usd)} USD`;
        prevEl.style.display = 'block';
    } else { prevEl.style.display = 'none'; }

    if (!category || !amount) { warnEl.style.display = 'none'; return; }
    const rule = POLICY[category];
    if (!rule) { warnEl.style.display = 'none'; return; }
    const usd = toUSD(amount, currency || 'USD');
    if (usd > rule.limit) {
        warnEl.textContent = `⚠️ This exceeds the ${category} limit of $${rule.limit}. This claim will be flagged for manager review.`;
        warnEl.style.display = 'block';
    } else { warnEl.style.display = 'none'; }
}

// ── MILEAGE CALCULATOR ────────────────────────────────────
function calcMileage() {
    const dist = parseFloat(document.getElementById('mileage-distance').value) || 0;
    const unit = document.getElementById('mileage-unit').value;
    const rate = MILEAGE_RATE[unit] || 0.67;
    const total = (dist * rate).toFixed(2);
    document.getElementById('mileage-calc-result').value = `$${total} USD`;
    return total;
}

// ── OCR SIMULATION ────────────────────────────────────────
function simulateOCR(file) {
    // Simulate extraction with slight randomness
    const vendors   = ['Starbucks','Delta Airlines','Marriott','Amazon','Office Depot','Uber'];
    const amounts   = ['24.50','89.00','145.00','312.75','56.30','98.20'];
    const dates     = ['2026-01-15','2026-02-03','2026-01-28','2026-03-10'];
    document.getElementById('ocr-amount').value = amounts[Math.floor(Math.random()*amounts.length)];
    document.getElementById('ocr-date').value   = dates[Math.floor(Math.random()*dates.length)];
    document.getElementById('ocr-vendor').value = vendors[Math.floor(Math.random()*vendors.length)];
    document.getElementById('ocr-result-card').style.display = 'block';
}

// ── REVIEW STEP ───────────────────────────────────────────
function buildReview() {
    const desc     = document.getElementById('expense-desc').value;
    const date     = document.getElementById('expense-date').value;
    const category = document.getElementById('expense-category').value;
    const amount   = document.getElementById('expense-amount').value;
    const currency = document.getElementById('expense-currency').value;
    const paidBy   = document.getElementById('expense-paidby').value;
    const remarks  = document.getElementById('expense-remarks').value;
    const usd      = toUSD(parseFloat(amount), currency);

    const policy   = checkPolicy({ category, amount: parseFloat(amount), currency });

    document.getElementById('review-content').innerHTML = `
        <div class="review-row"><span class="review-key">Description</span><span class="review-val">${desc}</span></div>
        <div class="review-row"><span class="review-key">Date</span><span class="review-val">${date}</span></div>
        <div class="review-row"><span class="review-key">Category</span><span class="review-val">${category}</span></div>
        <div class="review-row"><span class="review-key">Paid By</span><span class="review-val">${paidBy}</span></div>
        <div class="review-row"><span class="review-key">Amount</span><span class="review-val"><strong>${amount} ${currency}</strong></span></div>
        <div class="review-row"><span class="review-key">USD Equivalent</span><span class="review-val"><strong>${fmtUSD(usd)}</strong></span></div>
        <div class="review-row"><span class="review-key">Receipt</span><span class="review-val">${receiptDataURL ? '✅ Attached' : '⚠️ Not attached'}</span></div>
        <div class="review-row"><span class="review-key">Policy Status</span><span class="review-val" style="color:${policy.ok?'var(--secondary)':'var(--warning)'}">${policy.ok ? '✓ Within limits' : '⚠ Exceeds limit — will be flagged'}</span></div>
        ${remarks ? `<div class="review-row" style="grid-column:1/-1"><span class="review-key">Remarks</span><span class="review-val">${remarks}</span></div>` : ''}
    `;

    // Duplicate check
    const candidate = { ownerId: currentUser.id, category, date, amount: parseFloat(amount), currency, id:-1 };
    const dup = checkDuplicate(candidate);
    const dupEl = document.getElementById('duplicate-check-area');
    if (dup) {
        dupEl.innerHTML = `⚠️ <strong>Potential Duplicate!</strong> A similar claim "${dup.desc}" was already submitted on ${dup.date} for ${dup.amount} ${dup.currency}.`;
        dupEl.style.display = 'block';
    } else { dupEl.style.display = 'none'; }
}

// ── SUBMIT CLAIM ──────────────────────────────────────────
function submitClaim() {
    const newExp = {
        id:          Date.now(),
        desc:        document.getElementById('expense-desc').value.trim(),
        date:        document.getElementById('expense-date').value,
        category:    document.getElementById('expense-category').value,
        paidBy:      document.getElementById('expense-paidby').value,
        remarks:     document.getElementById('expense-remarks').value.trim(),
        amount:      parseFloat(document.getElementById('expense-amount').value),
        currency:    document.getElementById('expense-currency').value,
        status:      'Waiting Approval',
        owner:       currentUser.name,
        ownerId:     currentUser.id,
        receiptData: receiptDataURL,
        rejectionReason: '',
    };

    const all = getExpenses();
    all.unshift(newExp);
    saveExpenses(all);

    const policy = checkPolicy(newExp);
    UI.showToast(policy.ok ? '✅ Claim submitted successfully!' : '⚠️ Claim submitted (flagged for policy review).', policy.ok ? 'success' : 'warning');
    UI.switchView('dashboard-view');
}

// ── CSV EXPORT ────────────────────────────────────────────
function exportCSV() {
    const all = currentUser.role === 'employee'
        ? getExpenses().filter(e => e.ownerId === currentUser.id)
        : getExpenses();

    const header = ['ID','Description','Date','Category','Paid By','Amount','Currency','USD Equiv.','Status','Owner','Remarks'];
    const rows   = all.map(e => [
        e.id, `"${e.desc}"`, e.date, e.category, e.paidBy,
        e.amount, e.currency, toUSD(e.amount,e.currency).toFixed(2), e.status, e.owner, `"${e.remarks}"`
    ]);

    const csv = [header, ...rows].map(r => r.join(',')).join('\n');
    const blob = new Blob([csv], { type:'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `expenses_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    UI.showToast('CSV exported!');
}

// ── ANALYTICS ─────────────────────────────────────────────
function renderAnalytics() {
    const all = getExpenses();

    // Destroy old charts
    Object.values(charts).forEach(c => c.destroy?.());
    charts = {};

    // 1. Category spending
    const catData = {};
    all.filter(e => e.status !== 'Rejected').forEach(e => {
        const cat = e.category;
        catData[cat] = (catData[cat] || 0) + toUSD(e.amount, e.currency);
    });
    const catLabels = Object.keys(catData);
    const catColors = ['#2563eb','#10b981','#f59e0b','#8b5cf6','#ef4444','#06b6d4'];

    charts.category = new Chart(document.getElementById('category-chart'), {
        type: 'doughnut',
        data: {
            labels: catLabels,
            datasets: [{ data: catLabels.map(k => catData[k].toFixed(2)), backgroundColor: catColors, borderWidth:2, borderColor:'#fff' }]
        },
        options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'right', labels:{ font:{ family:'DM Sans', size:11 } } } } }
    });

    // 2. Status pie
    const statData = {};
    all.forEach(e => { statData[e.status] = (statData[e.status]||0)+1; });
    const statColors = { 'Draft':'#9ca3af','Waiting Approval':'#3b82f6','Approved':'#10b981','Rejected':'#ef4444','Paid':'#8b5cf6' };
    charts.status = new Chart(document.getElementById('status-chart'), {
        type: 'pie',
        data: {
            labels: Object.keys(statData),
            datasets: [{ data: Object.values(statData), backgroundColor: Object.keys(statData).map(s=>statColors[s]||'#999'), borderWidth:2, borderColor:'#fff' }]
        },
        options: { responsive:true, maintainAspectRatio:false, plugins:{ legend:{ position:'right', labels:{ font:{ family:'DM Sans', size:11 } } } } }
    });

    // 3. Monthly trend
    const monthly = {};
    all.filter(e => e.status !== 'Rejected').forEach(e => {
        const month = e.date.slice(0,7);
        monthly[month] = (monthly[month]||0) + toUSD(e.amount, e.currency);
    });
    const sortedMonths = Object.keys(monthly).sort();
    charts.trend = new Chart(document.getElementById('trend-chart'), {
        type: 'bar',
        data: {
            labels: sortedMonths.map(m => { const d=new Date(m+'-01'); return d.toLocaleString('default',{month:'short',year:'2-digit'}); }),
            datasets: [{
                label: 'Total (USD)',
                data: sortedMonths.map(m => monthly[m].toFixed(2)),
                backgroundColor: 'rgba(37,99,235,0.7)',
                borderRadius: 6,
            }]
        },
        options: {
            responsive:true, maintainAspectRatio:false,
            plugins: { legend:{ display:false } },
            scales: { y:{ beginAtZero:true, grid:{ color:'rgba(0,0,0,0.05)' }, ticks:{ callback: v => '$'+v } }, x:{ grid:{ display:false } } }
        }
    });

    // 4. Top spenders
    const spenderTotals = {};
    all.filter(e => e.status !== 'Rejected').forEach(e => {
        spenderTotals[e.owner] = (spenderTotals[e.owner]||0) + toUSD(e.amount, e.currency);
    });
    const sorted = Object.entries(spenderTotals).sort((a,b) => b[1]-a[1]);
    const maxVal  = sorted[0]?.[1] || 1;
    const container = document.getElementById('top-spenders-list');
    container.innerHTML = sorted.map(([name, total]) => `
        <div class="spender-row">
            <div class="spender-avatar">${name[0]}</div>
            <div class="spender-name">${name}</div>
            <div class="spender-bar-wrap"><div class="spender-bar" style="width:${(total/maxVal*100).toFixed(0)}%"></div></div>
            <div class="spender-amount">${fmtUSD(total)}</div>
        </div>
    `).join('');
}

// ── ROLE SWITCHING ────────────────────────────────────────
function applyRole(role) {
    currentUser = USERS[role] || USERS.employee;
    UI.updateSidebarUser();

    const navApprovals = document.getElementById('nav-approvals');
    const navNewClaim  = document.getElementById('nav-new-claim');
    const navAnalytics = document.getElementById('nav-analytics');

    if (role === 'manager' || role === 'finance') {
        navApprovals.style.display = '';
        navNewClaim.style.display  = 'none';
        navAnalytics.style.display = '';
        UI.switchView('approvals-view');
    } else {
        navApprovals.style.display = 'none';
        navNewClaim.style.display  = '';
        navAnalytics.style.display = '';
        UI.switchView('dashboard-view');
    }
    UI.showToast(`Switched to ${currentUser.name} (${role})`);
}

// ── RECEIPT FILE HANDLING ─────────────────────────────────
function handleReceiptFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { UI.showToast('File too large (max 5MB).','error'); return; }

    const reader = new FileReader();
    reader.onload = (ev) => {
        receiptDataURL = ev.target.result;
        const preview = document.getElementById('receipt-preview');
        const placeholder = document.getElementById('receipt-placeholder');
        placeholder.style.display = 'none';
        preview.style.display = '';
        if (file.type.startsWith('image/')) {
            preview.innerHTML = `
                <img src="${receiptDataURL}" style="max-width:100%;max-height:220px;border-radius:8px;object-fit:contain;">
                <p style="margin-top:0.5rem;font-size:0.8rem;color:var(--text-muted);">${file.name}</p>
                <button class="btn btn-outlined btn-sm" style="margin-top:0.5rem;" onclick="clearReceipt()">Remove</button>
            `;
        } else {
            preview.innerHTML = `
                <div style="padding:1.5rem;">📄 <strong>${file.name}</strong> — PDF attached</div>
                <button class="btn btn-outlined btn-sm" onclick="clearReceipt()">Remove</button>
            `;
        }
        // Simulate OCR after short delay
        setTimeout(() => simulateOCR(file), 600);
    };
    reader.readAsDataURL(file);
}

function clearReceipt() {
    receiptDataURL = null;
    document.getElementById('receipt-preview').style.display = 'none';
    document.getElementById('receipt-placeholder').style.display = '';
    document.getElementById('ocr-result-card').style.display = 'none';
}

// ── HELPER ────────────────────────────────────────────────
function set(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

// ── EVENT LISTENERS ───────────────────────────────────────
function setupEvents() {
    // Nav
    document.querySelectorAll('.nav-item').forEach(el => {
        el.addEventListener('click', () => {
            const target = el.dataset.target;
            if (target) UI.switchView(target);
        });
    });

    // Dashboard buttons
    document.getElementById('btn-create-new').addEventListener('click', () => UI.switchView('new-claim-view'));
    document.getElementById('btn-cancel-claim').addEventListener('click', () => UI.switchView('dashboard-view'));
    document.getElementById('export-csv-btn').addEventListener('click', exportCSV);

    // Filters
    ['search-input','filter-status','filter-category'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', renderDashboard);
    });

    // Manager filter
    document.getElementById('mgr-filter-status')?.addEventListener('change', renderApprovals);

    // Role switcher
    document.getElementById('role-selector').addEventListener('change', e => applyRole(e.target.value));

    // Reset
    document.getElementById('reset-btn').addEventListener('click', () => {
        if (!confirm('Reset all demo data?')) return;
        localStorage.removeItem('reimburse_expenses');
        initStore();
        UI.switchView('dashboard-view');
        UI.showToast('Data Reset to Demo State.');
    });

    // Wizard Step 1 → 2
    document.getElementById('btn-next-step1').addEventListener('click', () => {
        if (validateStep1()) goToStep(2);
    });

    // Wizard Step 2 ← back
    document.getElementById('btn-prev-step2').addEventListener('click', () => goToStep(1));

    // Wizard Step 2 → 3
    document.getElementById('btn-next-step2').addEventListener('click', () => { buildReview(); goToStep(3); });

    // Skip receipt
    document.getElementById('btn-skip-receipt').addEventListener('click', () => { buildReview(); goToStep(3); });

    // Wizard Step 3 ← back
    document.getElementById('btn-prev-step3').addEventListener('click', () => goToStep(2));

    // Submit
    document.getElementById('btn-submit-claim').addEventListener('click', submitClaim);

    // Category change → show mileage or not
    document.getElementById('expense-category').addEventListener('change', e => {
        document.getElementById('mileage-section').style.display = e.target.value === 'Mileage' ? '' : 'none';
        liveCheckPolicy();
    });

    // Live policy check
    ['expense-amount','expense-currency'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', liveCheckPolicy);
    });

    // Mileage calculator
    ['mileage-distance','mileage-unit'].forEach(id => {
        document.getElementById(id)?.addEventListener('input', calcMileage);
    });
    document.getElementById('apply-mileage-btn').addEventListener('click', () => {
        const val = calcMileage();
        document.getElementById('expense-amount').value = val;
        document.getElementById('expense-currency').value = 'USD';
        liveCheckPolicy();
        UI.showToast('Mileage amount applied!');
    });

    // Receipt file input
    const fileInput = document.getElementById('receipt-file-input');
    fileInput.addEventListener('change', e => handleReceiptFile(e.target.files[0]));

    // Drag & drop
    const dropZone = document.getElementById('receipt-drop-zone');
    dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('drag-over'); });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
    dropZone.addEventListener('drop', e => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        handleReceiptFile(e.dataTransfer.files[0]);
    });
    dropZone.addEventListener('click', () => { if (!receiptDataURL) fileInput.click(); });

    // Apply OCR data to form
    document.getElementById('apply-ocr-btn').addEventListener('click', () => {
        const amount = document.getElementById('ocr-amount').value;
        const date   = document.getElementById('ocr-date').value;
        if (amount) { document.getElementById('expense-amount').value = parseFloat(amount); liveCheckPolicy(); }
        if (date)   { document.getElementById('expense-date').value   = date; }
        UI.showToast('OCR data applied to form!');
    });

    // Rejection modal
    document.getElementById('cancel-reject').addEventListener('click', () => {
        document.getElementById('reject-modal').style.display = 'none';
        pendingRejectId = null;
    });
    document.getElementById('confirm-reject').addEventListener('click', confirmReject);
    document.getElementById('reject-modal').addEventListener('click', e => {
        if (e.target.id === 'reject-modal') { document.getElementById('reject-modal').style.display='none'; pendingRejectId=null; }
    });

    // Receipt modal close
    document.getElementById('close-receipt-modal').addEventListener('click', () => {
        document.getElementById('receipt-modal').style.display = 'none';
    });
    document.getElementById('receipt-modal').addEventListener('click', e => {
        if (e.target.id === 'receipt-modal') document.getElementById('receipt-modal').style.display='none';
    });

    // Set today's date as default
    const today = new Date().toISOString().split('T')[0];
    document.getElementById('expense-date').value = today;
}

// ── BOOTSTRAP ─────────────────────────────────────────────
async function initApp() {
    // Apply logged-in role from session
    const sessionRole = sessionStorage.getItem('reimburse_role') || 'employee';
    currentUser = USERS[sessionRole] || USERS.employee;

    // Lock role selector (cosmetic; real auth is session-based)
    const roleSelector = document.getElementById('role-selector');
    if (roleSelector) {
        roleSelector.value   = sessionRole;
        roleSelector.disabled = true;
        roleSelector.title   = 'Role is determined by your login session';
    }

    // Inject Logout button into sidebar
    const sidebarBottom = document.querySelector('.sidebar-bottom');
    if (sidebarBottom && !document.getElementById('logout-btn')) {
        const btn = document.createElement('button');
        btn.id          = 'logout-btn';
        btn.className   = 'btn btn-outlined btn-sm';
        btn.style.cssText = 'margin-top:0.5rem;width:100%;color:#ef4444;border-color:rgba(239,68,68,0.5);';
        btn.textContent = '⎋ Logout';
        btn.onclick = () => {
            sessionStorage.removeItem('reimburse_role');
            sessionStorage.removeItem('reimburse_user');
            window.location.href = 'login.html';
        };
        sidebarBottom.appendChild(btn);
    }

    initStore();
    setupEvents();
    applyRole(sessionRole);   // sets correct nav & view for the role
    UI.updateSidebarUser();
    await fetchExchangeRates();
    console.log('ReimburseIO ready. Role: ' + sessionRole);
}

document.addEventListener('DOMContentLoaded', initApp);
