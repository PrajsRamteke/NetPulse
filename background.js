// Store traffic data: tabId -> { totalBytes, recentBytes, lastUpdated, url, title, icon, breakdown, isActive }
let trafficData = {};
let isRecording = false;
let badgeInterval;

// Load data from storage on startup
chrome.storage.local.get(['trafficData', 'isRecording'], (result) => {
    if (result.trafficData) {
        trafficData = result.trafficData;
    }
    if (result.isRecording !== undefined) {
        isRecording = result.isRecording;
        if (isRecording) startBadgeUpdate();
    }
    console.log("NetPulse: Data loaded. Recording:", isRecording);
});

// Save data helper (debounced)
let saveTimeout;
function saveData() {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
        chrome.storage.local.set({ 
            trafficData: trafficData,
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
        
        // Format for badge (small space)
        let text = '';
        if (totalSpeed < 1024) text = totalSpeed + 'B';
        else if (totalSpeed < 1024 * 1024) text = (totalSpeed / 1024).toFixed(0) + 'K';
        else text = (totalSpeed / (1024 * 1024)).toFixed(1) + 'M';
        
        chrome.action.setBadgeText({ text: text });
        chrome.action.setBadgeBackgroundColor({ color: '#00e676' });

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
        if (tab.url) trafficData[tabId].url = new URL(tab.url).hostname;
        if (tab.title) trafficData[tabId].title = tab.title;
        if (tab.favIconUrl) trafficData[tabId].favIconUrl = tab.favIconUrl;
    }
});

// Monitor headers
chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
        if (!isRecording) return; 
        if (details.tabId === -1) return; 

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
                    isActive: true,
                    breakdown: { media: 0, image: 0, code: 0, other: 0 }
                };
                
                chrome.tabs.get(details.tabId, (tab) => {
                    if (chrome.runtime.lastError) return;
                    if (trafficData[details.tabId]) {
                        trafficData[details.tabId].url = new URL(tab.url).hostname;
                        trafficData[details.tabId].title = tab.title;
                        trafficData[details.tabId].favIconUrl = tab.favIconUrl;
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

// Listen for popup requests
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "getTrafficData") {
        sendResponse({ trafficData, isRecording });
        // Reset recentBytes
        for (const tabId in trafficData) {
            trafficData[tabId].recentBytes = 0;
        }
    } else if (request.action === "startRecording") {
        isRecording = true;
        startBadgeUpdate();
        saveData();
        sendResponse({ success: true, isRecording });
    } else if (request.action === "stopRecording") {
        isRecording = false;
        stopBadgeUpdate();
        saveData();
        sendResponse({ success: true, isRecording });
    } else if (request.action === "resetData") {
        trafficData = {};
        saveData();
        sendResponse({ success: true, trafficData });
    } else if (request.action === "deleteTab") {
        if (trafficData[request.id]) {
            delete trafficData[request.id];
            saveData();
        }
        sendResponse({ success: true });
    }
    return true;
});

console.log("NetPulse Background Monitor Active");