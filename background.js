// Store traffic data
let trafficData = {};
// Store session settings locally in background for auto-reset checks
let settings = { autoStop: 0, alertLimit: 0, ignoredDomains: "" }; 

let sessionData = {
    startTime: Date.now(),
    peakSpeed: 0,
    peakTime: null,
    totalHistory: 0 // Accumulate over resets if desired, or just session
};
let isRecording = false;
let badgeInterval;

// Load data from storage on startup
chrome.storage.local.get(['trafficData', 'isRecording', 'sessionData'], (result) => {
    if (result.trafficData) {
        trafficData = result.trafficData;
    }
    if (result.sessionData) {
        sessionData = result.sessionData;
    }
    if (result.userSettings) {
        settings = result.userSettings;
    }
    if (result.isRecording !== undefined) {
        isRecording = result.isRecording;
        if (isRecording) startBadgeUpdate();
    }
    // If no start time (first run/fresh), set it
    if (!sessionData.startTime) sessionData.startTime = Date.now();
    
    console.log("NetPulse: Data loaded. Recording:", isRecording);
});

// Save data helper (debounced)
let saveTimeout;
function saveData() {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
        chrome.storage.local.set({ 
            trafficData: trafficData,
            sessionData: sessionData,
            isRecording: isRecording
        });
    }, 2000); 
}

// Badge Update Logic
function startBadgeUpdate() {
    if (badgeInterval) clearInterval(badgeInterval);
    badgeInterval = setInterval(() => {
        if (!isRecording) {
            chrome.action.setBadgeText({ text: 'OFF' });
            chrome.action.setBadgeBackgroundColor({ color: '#777' });
            return;
        }

        let totalSpeed = 0;
        for (const id in trafficData) {
            totalSpeed += (trafficData[id].recentBytes || 0);
        }

        // Peak Tracking
        if (totalSpeed > sessionData.peakSpeed) {
            sessionData.peakSpeed = totalSpeed;
            sessionData.peakTime = Date.now();
        }
        
        // Auto-Reset Check (if recording)
        if (settings.autoStop && settings.autoStop > 0 && sessionData.startTime) {
            const elapsedMins = (Date.now() - sessionData.startTime) / 60000;
            if (elapsedMins >= settings.autoStop) {
                stopRecording();
                chrome.notifications.create({
                    type: 'basic',
                    iconUrl: 'icon.png',
                    title: 'NetPulse: Auto-Stopped',
                    message: `Recording stopped after ${settings.autoStop} minutes limit.`
                });
            }
        }
        
        // Data Limit Notification Check (Throttle: notify once per session or reset flag? For simplicity, just notify once)
        if (settings.alertLimit && settings.alertLimit > 0) {
             let totalBytes = 0;
             for (const id in trafficData) totalBytes += trafficData[id].totalBytes;
             const limitBytes = settings.alertLimit * 1024 * 1024;
             
             if (totalBytes >= limitBytes && !sessionData.limitNotified) {
                 sessionData.limitNotified = true;
                 chrome.notifications.create({
                    type: 'basic',
                    iconUrl: 'icon.png',
                    title: 'NetPulse: Data Limit Exceeded',
                    message: `You have exceeded your limit of ${settings.alertLimit} MB.`
                });
             }
        }

        // Format for badge (small space)
        let text = '';
        if (totalSpeed < 1024) text = totalSpeed + ' B'; // Space is limited but let's try
        else if (totalSpeed < 1024 * 1024) text = (totalSpeed / 1024).toFixed(0) + 'K';
        else text = (totalSpeed / (1024 * 1024)).toFixed(1) + 'M';
        
        // Dynamic Color based on speed (Simple heuristic: > 1MB/s = Red/Orange, else Green)
        const color = totalSpeed > 1024 * 1024 ? '#ff5252' : '#00e676';

        chrome.action.setBadgeText({ text: text });
        chrome.action.setBadgeBackgroundColor({ color: color });

    }, 1000);
}

function stopBadgeUpdate() {
    if (badgeInterval) clearInterval(badgeInterval);
    chrome.action.setBadgeText({ text: '' });
}

// Clean up closed tabs
chrome.tabs.onRemoved.addListener((tabId) => {
    if (trafficData[tabId]) {
        trafficData[tabId].isActive = false;
        trafficData[tabId].closedAt = Date.now();
        saveData();
    }
});

// Update tab info (title/url) when it changes
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    // Only init if we don't have it, OR if we are tracking headers (usually created there)
    // But to ensure we capture title updates for existing records:
    if (trafficData[tabId]) {
        trafficData[tabId].isActive = true;
        if (tab.url) {
             trafficData[tabId].url = new URL(tab.url).hostname;
             trafficData[tabId].isSecure = tab.url.startsWith('https');
        }
        if (tab.title) trafficData[tabId].title = tab.title;
        if (tab.favIconUrl) trafficData[tabId].favIconUrl = tab.favIconUrl;
    }
});

// Monitor headers
chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
        if (!isRecording) return; 
        if (details.tabId === -1) return; 

        // Domain Ignoring Check
        // We need the tab URL or request initiator to check against ignoredDomains
        // details.initiator often holds the origin. 
        if (settings.ignoredDomains && settings.ignoredDomains.trim().length > 0) {
            const ignoredList = settings.ignoredDomains.split(',').map(s => s.trim().toLowerCase()).filter(s => s);
            const initiator = details.initiator || ''; // e.g. https://example.com
            // Also check the tab's current known URL if we have it
            if (trafficData[details.tabId]) {
                const tabUrl = trafficData[details.tabId].url;
                if (tabUrl && ignoredList.some(d => tabUrl.toLowerCase().includes(d))) return;
            }
            if (initiator && ignoredList.some(d => initiator.toLowerCase().includes(d))) return;
        } 

        // Try to get Content-Length
        const contentLengthHeader = details.responseHeaders.find(h => h.name.toLowerCase() === 'content-length');
        const contentTypeHeader = details.responseHeaders.find(h => h.name.toLowerCase() === 'content-type');
        
        let size = 0;
        if (contentLengthHeader && contentLengthHeader.value) {
            size = parseInt(contentLengthHeader.value, 10);
        } else {
            size = 1000; 
        }

        // Determine Type
        let type = 'other';
        if (contentTypeHeader && contentTypeHeader.value) {
            const val = contentTypeHeader.value.toLowerCase();
            if (val.includes('video') || val.includes('audio')) type = 'media';
            else if (val.includes('image')) type = 'image';
            else if (val.includes('script') || val.includes('javascript') || val.includes('json') || val.includes('css')) type = 'code';
        }

        if (size > 0) {
            if (!trafficData[details.tabId]) {
                trafficData[details.tabId] = { 
                    totalBytes: 0, 
                    recentBytes: 0, 
                    lastUpdated: Date.now(),
                    url: '', 
                    title: 'Loading...', 
                    favIconUrl: '',
                    isSecure: false,
                    isActive: true,
                    breakdown: { media: 0, image: 0, code: 0, other: 0 }
                };
                
                chrome.tabs.get(details.tabId, (tab) => {
                    if (chrome.runtime.lastError) return;
                    if (trafficData[details.tabId]) {
                        trafficData[details.tabId].url = new URL(tab.url).hostname;
                        trafficData[details.tabId].title = tab.title;
                        trafficData[details.tabId].favIconUrl = tab.favIconUrl;
                        trafficData[details.tabId].isSecure = tab.url.startsWith('https');
                    }
                });
            }

            const tabData = trafficData[details.tabId];
            tabData.totalBytes += size;
            tabData.recentBytes += size;
            tabData.lastUpdated = Date.now();
            
            // BREAKDOWN UPDATE
            if (!tabData.breakdown) tabData.breakdown = { media: 0, image: 0, code: 0, other: 0 };
            tabData.breakdown[type] = (tabData.breakdown[type] || 0) + size;
            
            saveData();
        }
    },
    { urls: ["<all_urls>"] },
    ["responseHeaders"]
);

function stopRecording() {
    isRecording = false;
    stopBadgeUpdate();
    saveData();
}

// Listen for popup requests
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "getTrafficData") {
        sendResponse({ trafficData, isRecording, sessionData });
        // Reset recentBytes
        for (const tabId in trafficData) {
            trafficData[tabId].recentBytes = 0;
        }
    } else if (request.action === "startRecording") {
        isRecording = true;
        sessionData.limitNotified = false; // Reset info flag
        startBadgeUpdate();
        saveData();
        sendResponse({ success: true, isRecording });
    } else if (request.action === "stopRecording") {
        stopRecording();
        sendResponse({ success: true, isRecording });
    } else if (request.action === "resetData") {
        trafficData = {};
        sessionData = {
            startTime: Date.now(),
            peakSpeed: 0,
            peakTime: null,
            totalHistory: (sessionData.totalHistory || 0)
        };
        saveData();
        sendResponse({ success: true, trafficData, sessionData });
    } else if (request.action === "updateSettings") {
        settings = request.settings;
        sendResponse({ success: true });
    } else if (request.action === "deleteTab") {
        if (trafficData[request.id]) {
            delete trafficData[request.id];
            saveData();
        }
        sendResponse({ success: true });
    } else if (request.action === "suspendTab") {
        if (request.id) {
            chrome.tabs.discard(parseInt(request.id), (entry) => {
                 if (chrome.runtime.lastError) console.error(chrome.runtime.lastError);
            });
        }
        sendResponse({ success: true });
    }
    return true;
});

console.log("NetPulse Background Monitor Active");