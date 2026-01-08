// Store history for the chart
const historySize = 30;
let chartData = new Array(historySize).fill(0);

// Canvas Setup
const canvas = document.getElementById('perfChart');
const ctx = canvas.getContext('2d');

function resizeCanvas() {
    canvas.width = canvas.parentElement.clientWidth;
    canvas.height = canvas.parentElement.clientHeight;
}
window.addEventListener('resize', resizeCanvas);
resizeCanvas();

// Format bytes
function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// Draw the Line Chart
function drawChart(currentTotal) {
    chartData.shift();
    chartData.push(currentTotal);
    
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const maxVal = Math.max(...chartData, 100);
    const stepX = w / (historySize - 1);

    ctx.beginPath();
    ctx.moveTo(0, h - (chartData[0] / maxVal) * h);
    
    for(let i = 1; i < chartData.length; i++) {
        const x = i * stepX;
        const y = h - (chartData[i] / maxVal) * h;
        ctx.lineTo(x, y);
    }

    ctx.strokeStyle = '#00e676';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Gradient Fill
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(0, 230, 118, 0.2)');
    grad.addColorStop(1, 'rgba(0, 230, 118, 0)');
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.fillStyle = grad;
    ctx.fill();
}

// Main Update Function
// DOM Elements
const toggleBtn = document.getElementById('toggle-btn');
const resetBtn = document.getElementById('reset-btn');
const exportBtn = document.getElementById('export-btn');
const statusIndicator = document.getElementById('status-indicator');
const tabListEl = document.getElementById('tab-list');
const viewTabs = document.querySelectorAll('.view-tab');
const searchInput = document.getElementById('search-input');

// Settings Elements
const settingsBtn = document.getElementById('settings-btn');
const settingsPnl = document.getElementById('settings-pnl');
const closeSettings = document.getElementById('close-settings');
const compactModeCheckbox = document.getElementById('compact-mode');
const alertLimitInput = document.getElementById('alert-limit');
const autoStopInput = document.getElementById('auto-stop');
const jsonExportBtn = document.getElementById('json-export-btn');

// Stats Elements
const peakSpeedEl = document.getElementById('peak-speed');
const healthIndEl = document.getElementById('health-ind');
const totalNetEl = document.getElementById('total-net');
const sessionTotalEl = document.getElementById('session-total');
const activeTabsEl = document.getElementById('active-tabs-count');
const topConsumerEl = document.getElementById('top-consumer');
const topConsumerValEl = document.getElementById('top-consumer-val');

let isRecording = false;
let currentView = 'tabs'; 
let trafficData = {};
let maxSpeed = 0;
let autoStopTimer = null;
let settings = {
    compact: false,
    alertLimit: 0, // MB
    autoStop: 0 // Minutes
};

// Utils: Load Settings
chrome.storage.local.get(['userSettings'], (res) => {
    if (res.userSettings) {
        settings = res.userSettings;
        applySettings();
    }
});

function saveSettings() {
    chrome.storage.local.set({ userSettings: settings });
}

function applySettings() {
    compactModeCheckbox.checked = settings.compact;
    alertLimitInput.value = settings.alertLimit || '';
    autoStopInput.value = settings.autoStop || '';
    
    if (settings.compact) document.body.classList.add('compact');
    else document.body.classList.remove('compact');
}

// Event Listeners: Settings
settingsBtn.addEventListener('click', () => settingsPnl.classList.remove('hidden'));
closeSettings.addEventListener('click', () => {
    settingsPnl.classList.add('hidden');
    // Save on close
    settings.compact = compactModeCheckbox.checked;
    settings.alertLimit = parseInt(alertLimitInput.value) || 0;
    settings.autoStop = parseInt(autoStopInput.value) || 0;
    saveSettings();
    applySettings();
});

compactModeCheckbox.addEventListener('change', () => {
    settings.compact = compactModeCheckbox.checked;
    saveSettings();
    applySettings();
});

// JSON Export
jsonExportBtn.addEventListener('click', () => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(trafficData, null, 2));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", "netpulse_data.json");
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
});


// View Switching
viewTabs.forEach(tab => {
    tab.addEventListener('click', () => {
        viewTabs.forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        currentView = tab.dataset.view;
        renderList(); 
    });
});

// Search
searchInput.addEventListener('input', () => {
    renderList();
});

// Handle Start/Stop
toggleBtn.addEventListener('click', async () => {
    const action = isRecording ? "stopRecording" : "startRecording";
    const response = await chrome.runtime.sendMessage({ action });
    if (response) {
        isRecording = response.isRecording;
        updateControls();
    }
    updateStats();
});

// Handle Reset
resetBtn.addEventListener('click', async () => {
    if (confirm("Reset all network usage data?")) {
        await chrome.runtime.sendMessage({ action: "resetData" });
        chartData.fill(0); 
        maxSpeed = 0;
        updateStats();
    }
});

// Handle CSV Export
exportBtn.addEventListener('click', () => {
    exportData();
});

function updateControls() {
    if (isRecording) {
        toggleBtn.textContent = "Stop";
        toggleBtn.classList.remove('stopped');
        statusIndicator.textContent = "Monitoring Active";
        statusIndicator.style.color = "#00e676";
        
        // Handle Auto-Stop Logic
        if (settings.autoStop > 0 && !autoStopTimer) {
             autoStopTimer = setTimeout(async () => {
                 if (isRecording) {
                     await chrome.runtime.sendMessage({ action: "stopRecording" });
                     isRecording = false;
                     statusIndicator.textContent = "Auto-Stopped";
                     updateControls();
                     alert("NetPulse: Auto-stopped recording after " + settings.autoStop + " mins.");
                 }
             }, settings.autoStop * 60 * 1000);
        }

    } else {
        toggleBtn.textContent = "Start";
        toggleBtn.classList.add('stopped');
        statusIndicator.textContent = "Monitoring Paused";
        statusIndicator.style.color = "#ff5252";
        if (autoStopTimer) { clearTimeout(autoStopTimer); autoStopTimer = null; }
    }
}

// Data Export Logic (CSV)
function exportData() {
    const rows = [["Type", "Name", "URL", "Total Bytes", "Media", "Image", "Code", "Other"]];
    
    // Aggregated Sites
    const sites = aggregateByDomain(trafficData);
    sites.forEach(site => {
        rows.push(["Site", site.domain, site.domain, site.total, 
            site.breakdown?.media||0, site.breakdown?.image||0, site.breakdown?.code||0, site.breakdown?.other||0]);
    });

    // Individual Tabs
    for (const tabId in trafficData) {
        const d = trafficData[tabId];
        const bd = d.breakdown || {};
        rows.push(["Tab", d.title, d.url, d.totalBytes, bd.media||0, bd.image||0, bd.code||0, bd.other||0]);
    }

    const csvContent = "data:text/csv;charset=utf-8," 
        + rows.map(e => e.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");
        
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `netpulse_report_${new Date().toISOString().slice(0,10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
}

// Aggregation Logic
function aggregateByDomain(data) {
    const domains = {};
    for (const tabId in data) {
        const d = data[tabId];
        const domain = d.url || 'Unknown';
        
        if (!domains[domain]) {
            domains[domain] = {
                domain: domain,
                total: 0,
                speed: 0,
                activeTabs: 0,
                favIconUrl: d.favIconUrl,
                breakdown: { media: 0, image: 0, code: 0, other: 0 }
            };
        }
        
        domains[domain].total += (d.totalBytes || 0);
        domains[domain].speed += (d.recentBytes || 0);
        
        if (d.isActive !== false) domains[domain].activeTabs += 1;
        if (!domains[domain].favIconUrl && d.favIconUrl) domains[domain].favIconUrl = d.favIconUrl;

        // Sum Breakdown
        if (d.breakdown) {
            domains[domain].breakdown.media += (d.breakdown.media || 0);
            domains[domain].breakdown.image += (d.breakdown.image || 0);
            domains[domain].breakdown.code += (d.breakdown.code || 0);
            domains[domain].breakdown.other += (d.breakdown.other || 0);
        }
    }
    return Object.values(domains);
}

// Chart Logic (Pie)
function drawPieChart(items) {
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    
    // Get top 5 consumers
    const sorted = [...items].sort((a, b) => b.total - a.total).slice(0, 5);
    const total = items.reduce((sum, item) => sum + item.total, 0);
    
    if (total === 0) {
        ctx.fillStyle = '#444';
        ctx.font = '10px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText("No Data", w/2, h/2 + 3);
        return;
    }

    let startAngle = 0;
    const colors = ['#00e676', '#2979ff', '#ff1744', '#ffea00', '#e040fb', '#777'];
    
    const centerX = w / 2;
    const centerY = h / 2;
    const radius = Math.min(w, h) / 2 - 5;
    
    sorted.forEach((item, index) => {
        const sliceAngle = (item.total / total) * 2 * Math.PI;
        ctx.beginPath();
        ctx.moveTo(centerX, centerY);
        ctx.arc(centerX, centerY, radius, startAngle, startAngle + sliceAngle);
        ctx.closePath();
        ctx.fillStyle = colors[index % colors.length];
        ctx.fill();
        startAngle += sliceAngle;
    });

    ctx.beginPath();
    ctx.arc(centerX, centerY, radius * 0.6, 0, 2 * Math.PI);
    ctx.fillStyle = '#2c2c2c'; 
    ctx.fill();
}


// Main Update Function
async function updateStats() {
    try {
        const response = await chrome.runtime.sendMessage({ action: "getTrafficData" });
        trafficData = response?.trafficData || {};
        
        if (response && response.isRecording !== undefined) {
            if (isRecording !== response.isRecording) {
                isRecording = response.isRecording;
                updateControls();
            }
        }
        
        let totalSpeed = 0;
        let sessionTotal = 0;
        
        for (const tabId in trafficData) {
            totalSpeed += (trafficData[tabId].recentBytes || 0);
            sessionTotal += (trafficData[tabId].totalBytes || 0);
        }

        // Peak Speed Update
        if (totalSpeed > maxSpeed) maxSpeed = totalSpeed;
        
        // Update Stats
        totalNetEl.innerText = formatBytes(totalSpeed) + '/s';
        sessionTotalEl.innerText = formatBytes(sessionTotal);
        peakSpeedEl.innerText = "Peak: " + formatBytes(maxSpeed) + "/s";

        // Health Indicator (Simple Heuristic for now)
        if (totalSpeed > 5 * 1024 * 1024) {  // > 5MB/s
            healthIndEl.innerText = "Network: Heavy Load";
            healthIndEl.style.color = "#ffea00";
        } else if (totalSpeed === 0 && isRecording) {
             healthIndEl.innerText = "Network: Idle";
             healthIndEl.style.color = "#888";
        } else {
            healthIndEl.innerText = "Network: Stable";
            healthIndEl.style.color = "#00e676";
        }

        if (settings.alertLimit > 0) {
            const limitBytes = settings.alertLimit * 1024 * 1024;
            if (sessionTotal > limitBytes) {
                sessionTotalEl.style.color = "#ff1744"; // Red warning
                healthIndEl.innerText = "LIMIT EXCEEDED";
                healthIndEl.style.color = "#ff1744";
            } else {
                sessionTotalEl.style.color = "#fff";
            }
        }

        const items = aggregateByDomain(trafficData);
        
        // Update New Widgets
        // 1. Active Tabs
        let activeCount = 0;
        for(const tId in trafficData) {
            if(trafficData[tId].isActive !== false) activeCount++;
        }
        activeTabsEl.innerText = activeCount;

        // 2. Top Consumer
        if (items.length > 0) {
            const topItem = items.reduce((prev, current) => (prev.total > current.total) ? prev : current);
            topConsumerEl.innerText = topItem.domain || 'Unknown';
            topConsumerEl.title = topItem.domain || 'Unknown'; // Tooltip for long names
            topConsumerValEl.innerText = formatBytes(topItem.total);
        } else {
            topConsumerEl.innerText = '-';
            topConsumerValEl.innerText = '0 B';
        }
        if (isRecording) {
            drawChart(totalSpeed); // Line Chart
        } else {
            // Recalculate Totals for Pie Chart to include closed tabs correctly
            // (Usage logic: we use `items` which handles aggregation)
            drawPieChart(items);
        }

        renderList();

    } catch (error) {
        // console.error(error);
    }
}

function renderList() {
    let items = [];
    const query = searchInput.value.toLowerCase();
    
    if (currentView === 'sites') {
        const sites = aggregateByDomain(trafficData);
        items = sites.map(s => ({
            id: s.domain, // Using domain as ID for site view
            title: s.domain,
            url: s.domain,
            favIconUrl: s.favIconUrl,
            speed: s.speed,
            total: s.total,
            badge: s.activeTabs > 0 ? s.activeTabs : null,
            breakdown: s.breakdown
        }));
    } else {
        // Tab View
        for (const tabId in trafficData) {
            const d = trafficData[tabId];
            if (d.isActive === false) continue;
             if (d.totalBytes > 0 || d.recentBytes > 0) {
                items.push({
                    id: tabId,
                    title: d.title,
                    url: d.url,
                    favIconUrl: d.favIconUrl,
                    speed: d.recentBytes || 0,
                    total: d.totalBytes || 0,
                    breakdown: d.breakdown
                });
             }
        }
    }

    // Search Filter
    if (query) {
        items = items.filter(item => 
            (item.title && item.title.toLowerCase().includes(query)) || 
            (item.url && item.url.toLowerCase().includes(query))
        );
    }

    // Sort
    if (isRecording) {
        items.sort((a, b) => b.speed - a.speed || b.total - a.total);
    } else {
        items.sort((a, b) => b.total - a.total);
    }
    
    // Render
    const topItems = items.slice(0, 30); // Show more items
    
    if (topItems.length === 0) {
        tabListEl.innerHTML = '<div style="text-align:center; padding:10px; color:#666; font-size:11px;">No data found</div>';
        return;
    }

    // DOM Sync
    if (tabListEl.firstElementChild && !tabListEl.firstElementChild.classList.contains('tab-item')) {
         tabListEl.innerHTML = '';
    }
    while (tabListEl.children.length > topItems.length) {
        tabListEl.removeChild(tabListEl.lastChild);
    }

    topItems.forEach((stat, index) => {
        let item = tabListEl.children[index];
        if (!item) {
            item = document.createElement('div');
            item.className = 'tab-item';
            item.innerHTML = `
                <div class="tab-img-container"></div>
                <div class="tab-info">
                    <div class="tab-title"></div>
                    <div class="tab-url"></div>
                    <div class="res-bar">
                        <div class="res-seg res-media" style="width:0%"></div>
                        <div class="res-seg res-img" style="width:0%"></div>
                        <div class="res-seg res-code" style="width:0%"></div>
                    </div>
                </div>
                <div class="stats-group" style="text-align:right;">
                    <div class="usage speed"></div>
                    <div class="usage total"></div>
                </div>
                <button class="del-btn" title="Clear this">x</button>
            `;
            // Add delete listener (closure works as we rebuild if count changes, mostly)
            // Ideally delegate, but for simplicity:
            item.querySelector('.del-btn').addEventListener('click', async (e) => {
                e.stopPropagation();
                if (stat.id) {
                     // If site view, we might need to delete all tabs for that site? 
                     // For now, simplify: only support delete in Tab view or if ID maps cleanly.
                     // Background logic supports deleting by ID.
                     // In Site view, 'id' is domain string. We'd need to find all active tabs. 
                     // Let's only enable delete for TabView for safety now.
                     if (currentView === 'tabs') {
                         await chrome.runtime.sendMessage({ action: "deleteTab", id: stat.id });
                         // Update local ref immediately to feel responsive
                         delete trafficData[stat.id];
                         updateStats();
                     } else {
                         alert("Please clear individual tabs or Reset All.");
                     }
                }
            });
            tabListEl.appendChild(item);
        }

         const imgContainer = item.querySelector('.tab-img-container');
         const currentImg = imgContainer.querySelector('img');
         if (stat.favIconUrl) {
             if (!currentImg || currentImg.src !== stat.favIconUrl) {
                 imgContainer.innerHTML = `<img src="${stat.favIconUrl}" class="tab-img">`;
             }
         } else {
             imgContainer.innerHTML = `<div class="tab-img"></div>`;
         }

         // Title & Badge
         const titleEl = item.querySelector('.tab-title');
         titleEl.textContent = stat.title;
         if (stat.badge) {
             let badge = titleEl.querySelector('.count-badge');
             if (!badge) {
                badge = document.createElement('span');
                badge.className = 'count-badge';
                badge.style.cssText = 'background:#444; color:#fff; font-size:9px; padding:1px 4px; border-radius:3px; margin-left:6px; vertical-align:middle;';
                titleEl.appendChild(badge);
             }
             badge.textContent = stat.badge;
         } else {
             const badge = titleEl.querySelector('.count-badge');
             if (badge) badge.remove();
         }

         item.querySelector('.tab-url').textContent = stat.url;
         
         const speedEl = item.querySelector('.usage.speed');
         speedEl.textContent = formatBytes(stat.speed) + '/s';
         speedEl.className = stat.speed > 50000 ? 'usage speed high-usage' : 'usage speed';
         
         item.querySelector('.usage.total').textContent = formatBytes(stat.total);

         // Resource Bar Update
         const bd = stat.breakdown || { media: 0, image: 0, code: 0, other: 0 };
         const totalBd = (bd.media + bd.image + bd.code + bd.other) || 1; 
         
         item.querySelector('.res-media').style.width = (bd.media / totalBd * 100) + '%';
         item.querySelector('.res-img').style.width = (bd.image / totalBd * 100) + '%';
         item.querySelector('.res-code').style.width = (bd.code / totalBd * 100) + '%';
         
         // Delete Button visibility
         const delBtn = item.querySelector('.del-btn');
         delBtn.style.display = currentView === 'tabs' ? 'block' : 'none';

    });
}


// Run update every 1 second
// Also run updateControls initially to set correct state visual
updateControls();
setInterval(updateStats, 1000);
updateStats(); // Initial run