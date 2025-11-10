import { AudioPlayer } from './lib/play/AudioPlayer.js';
import { ChatHistoryManager } from "./lib/util/ChatHistoryManager.js";

// Extract session ID from URL
const pathParts = window.location.pathname.split('/');
const interviewSessionId = pathParts[pathParts.length - 1];

let socket;
let SYSTEM_PROMPT = '';

// DOM elements
const startButton = document.getElementById('start');
const stopButton = document.getElementById('stop');
const statusElement = document.getElementById('status');
const chatContainer = document.getElementById('chat-container');

// Initialize the interview session
async function initializeInterviewSession() {
    if (!interviewSessionId || interviewSessionId === 'interview') {
        statusElement.textContent = "Invalid interview link";
        statusElement.className = "error";
        return;
    }

    try {
        // Fetch session details
        const response = await fetch(`/api/session/${interviewSessionId}`);
        if (!response.ok) {
            throw new Error('Interview session not found');
        }

        const session = await response.json();
        SYSTEM_PROMPT = session.systemPrompt;

        // Connect to socket with interview session ID
        socket = io({
            query: { interviewSessionId }
        });

        // Set up all socket listeners
        setupSocketListeners();

        // Initialize audio
        await initAudio();

    } catch (error) {
        console.error('Error loading interview session:', error);
        statusElement.textContent = "Error: " + error.message;
        statusElement.className = "error";
    }
}

// Chat history management
let chat = { history: [] };
const chatRef = { current: chat };
const chatHistoryManager = ChatHistoryManager.getInstance(
    chatRef,
    (newChat) => {
        chat = { ...newChat };
        chatRef.current = chat;
        updateChatUI();
    }
);

// Audio processing variables
let audioContext;
let audioStream;
let isStreaming = false;
let processor;
let sourceNode;
let waitingForAssistantResponse = false;
let waitingForUserTranscription = false;
let userThinkingIndicator = null;
let assistantThinkingIndicator = null;
let transcriptionReceived = false;
let displayAssistantText = false;
let role;
const audioPlayer = new AudioPlayer();
let sessionInitialized = false;
let manualDisconnect = false;

let samplingRatio = 1;
const TARGET_SAMPLE_RATE = 16000;
const isFirefox = navigator.userAgent.toLowerCase().includes('firefox');

// Initialize WebSocket audio
async function initAudio() {
    try {
        statusElement.textContent = "Requesting microphone access...";
        statusElement.className = "connecting";

        // Request microphone access
        audioStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true
            }
        });

        if (isFirefox) {
            audioContext = new AudioContext();
        } else {
            audioContext = new AudioContext({
                sampleRate: TARGET_SAMPLE_RATE
            });
        }

        samplingRatio = audioContext.sampleRate / TARGET_SAMPLE_RATE;
        console.log(`Debug AudioContext- sampleRate: ${audioContext.sampleRate} samplingRatio: ${samplingRatio}`)

        await audioPlayer.start();

        statusElement.textContent = "Microphone ready. Click Start to begin.";
        statusElement.className = "ready";
        startButton.disabled = false;
    } catch (error) {
        console.error("Error accessing microphone:", error);
        statusElement.textContent = "Error: " + error.message;
        statusElement.className = "error";
    }
}

// Initialize the session with Bedrock
async function initializeSession() {
    if (sessionInitialized) return;

    statusElement.textContent = "Initializing session...";

    try {
        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Connection timeout')), 5000);

            socket.emit('initializeConnection', (ack) => {
                clearTimeout(timeout);
                if (ack?.success) resolve();
                else reject(new Error(ack?.error || 'Connection failed'));
            });
        });

        await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Audio setup timeout')), 10000);

            socket.once('audioReady', () => {
                clearTimeout(timeout);
                resolve();
            });

            socket.emit('promptStart');
            socket.emit('systemPrompt', SYSTEM_PROMPT);
            socket.emit('audioStart');
        });

        sessionInitialized = true;
        statusElement.textContent = "Session initialized successfully";
    } catch (error) {
        console.error("Failed to initialize session:", error);
        statusElement.textContent = "Error initializing session";
        statusElement.className = "error";
        throw error;
    }
}

async function startStreaming() {
    if (isStreaming) return;

    try {
        if (!socket.connected) {
            socket.connect();
            await new Promise((resolve) => {
                if (socket.connected) {
                    resolve();
                } else {
                    socket.once('connect', resolve);
                }
            });
        }

        if (!audioPlayer.initialized) {
            await audioPlayer.start();
        }

        if (!sessionInitialized) {
            await initializeSession();
        }

        sourceNode = audioContext.createMediaStreamSource(audioStream);

        if (audioContext.createScriptProcessor) {
            processor = audioContext.createScriptProcessor(512, 1, 1);

            processor.onaudioprocess = (e) => {
                if (!isStreaming) return;

                const inputData = e.inputBuffer.getChannelData(0);
                const numSamples = Math.round(inputData.length / samplingRatio)
                const pcmData = isFirefox ? (new Int16Array(numSamples)) : (new Int16Array(inputData.length));

                if (isFirefox) {
                    for (let i = 0; i < inputData.length; i++) {
                        pcmData[i] = Math.max(-1, Math.min(1, inputData[i * samplingRatio])) * 0x7FFF;
                    }
                } else {
                    for (let i = 0; i < inputData.length; i++) {
                        pcmData[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7FFF;
                    }
                }

                const base64Data = arrayBufferToBase64(pcmData.buffer);
                socket.emit('audioInput', base64Data);
            };

            sourceNode.connect(processor);
            processor.connect(audioContext.destination);
        }

        isStreaming = true;
        startButton.disabled = true;
        stopButton.disabled = false;
        statusElement.textContent = "Streaming... Speak now";
        statusElement.className = "recording";

        transcriptionReceived = false;
        showUserThinkingIndicator();

    } catch (error) {
        console.error("Error starting recording:", error);
        statusElement.textContent = "Error: " + error.message;
        statusElement.className = "error";
    }
}

function arrayBufferToBase64(buffer) {
    const binary = [];
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.byteLength; i++) {
        binary.push(String.fromCharCode(bytes[i]));
    }
    return btoa(binary.join(''));
}

function stopStreaming() {
    if (!isStreaming) return;

    isStreaming = false;

    if (processor) {
        processor.disconnect();
        sourceNode.disconnect();
    }

    startButton.disabled = false;
    stopButton.disabled = true;
    statusElement.textContent = "Processing...";
    statusElement.className = "processing";

    audioPlayer.bargeIn();
    socket.emit('stopAudio');

    chatHistoryManager.endTurn();
    sessionInitialized = false;
    manualDisconnect = true;
    socket.disconnect();

    statusElement.textContent = "Stopped. Click Start to begin new session.";
    statusElement.className = "ready";
}

function base64ToFloat32Array(base64String) {
    try {
        const binaryString = window.atob(base64String);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
            bytes[i] = binaryString.charCodeAt(i);
        }

        const int16Array = new Int16Array(bytes.buffer);
        const float32Array = new Float32Array(int16Array.length);
        for (let i = 0; i < int16Array.length; i++) {
            float32Array[i] = int16Array[i] / 32768.0;
        }

        return float32Array;
    } catch (error) {
        console.error('Error in base64ToFloat32Array:', error);
        throw error;
    }
}

function handleTextOutput(data) {
    console.log("Processing text output:", data);
    if (data.content) {
        const messageData = {
            role: data.role,
            message: data.content
        };
        chatHistoryManager.addTextMessage(messageData);
    }
}

function updateChatUI() {
    if (!chatContainer) {
        console.error("Chat container not found");
        return;
    }

    chatContainer.innerHTML = '';

    chat.history.forEach(item => {
        if (item.endOfConversation) {
            const endDiv = document.createElement('div');
            endDiv.className = 'message system';
            endDiv.textContent = "Conversation ended";
            chatContainer.appendChild(endDiv);
            return;
        }

        if (item.role) {
            const messageDiv = document.createElement('div');
            const roleLowerCase = item.role.toLowerCase();
            messageDiv.className = `message ${roleLowerCase}`;

            const roleLabel = document.createElement('div');
            roleLabel.className = 'role-label';
            roleLabel.textContent = item.role;
            messageDiv.appendChild(roleLabel);

            const content = document.createElement('div');
            content.textContent = item.message || "No content";
            messageDiv.appendChild(content);

            chatContainer.appendChild(messageDiv);
        }
    });

    if (waitingForUserTranscription) {
        showUserThinkingIndicator();
    }

    if (waitingForAssistantResponse) {
        showAssistantThinkingIndicator();
    }

    chatContainer.scrollTop = chatContainer.scrollHeight;
}

function showUserThinkingIndicator() {
    hideUserThinkingIndicator();

    waitingForUserTranscription = true;
    userThinkingIndicator = document.createElement('div');
    userThinkingIndicator.className = 'message user thinking';

    const roleLabel = document.createElement('div');
    roleLabel.className = 'role-label';
    roleLabel.textContent = 'USER';
    userThinkingIndicator.appendChild(roleLabel);

    const listeningText = document.createElement('div');
    listeningText.className = 'thinking-text';
    listeningText.textContent = 'Listening';
    userThinkingIndicator.appendChild(listeningText);

    const dotContainer = document.createElement('div');
    dotContainer.className = 'thinking-dots';

    for (let i = 0; i < 3; i++) {
        const dot = document.createElement('span');
        dot.className = 'dot';
        dotContainer.appendChild(dot);
    }

    userThinkingIndicator.appendChild(dotContainer);
    chatContainer.appendChild(userThinkingIndicator);
    chatContainer.scrollTop = chatContainer.scrollHeight;
}

function showAssistantThinkingIndicator() {
    hideAssistantThinkingIndicator();

    waitingForAssistantResponse = true;
    assistantThinkingIndicator = document.createElement('div');
    assistantThinkingIndicator.className = 'message assistant thinking';

    const roleLabel = document.createElement('div');
    roleLabel.className = 'role-label';
    roleLabel.textContent = 'ASSISTANT';
    assistantThinkingIndicator.appendChild(roleLabel);

    const thinkingText = document.createElement('div');
    thinkingText.className = 'thinking-text';
    thinkingText.textContent = 'Thinking';
    assistantThinkingIndicator.appendChild(thinkingText);

    const dotContainer = document.createElement('div');
    dotContainer.className = 'thinking-dots';

    for (let i = 0; i < 3; i++) {
        const dot = document.createElement('span');
        dot.className = 'dot';
        dotContainer.appendChild(dot);
    }

    assistantThinkingIndicator.appendChild(dotContainer);
    chatContainer.appendChild(assistantThinkingIndicator);
    chatContainer.scrollTop = chatContainer.scrollHeight;
}

function hideUserThinkingIndicator() {
    waitingForUserTranscription = false;
    if (userThinkingIndicator && userThinkingIndicator.parentNode) {
        userThinkingIndicator.parentNode.removeChild(userThinkingIndicator);
    }
    userThinkingIndicator = null;
}

function hideAssistantThinkingIndicator() {
    waitingForAssistantResponse = false;
    if (assistantThinkingIndicator && assistantThinkingIndicator.parentNode) {
        assistantThinkingIndicator.parentNode.removeChild(assistantThinkingIndicator);
    }
    assistantThinkingIndicator = null;
}

// Set up socket event listeners
function setupSocketListeners() {
    socket.on('contentStart', (data) => {
        console.log('Content start received:', data);

        if (data.type === 'TEXT') {
            role = data.role;
            if (data.role === 'USER') {
                hideUserThinkingIndicator();
            }
            else if (data.role === 'ASSISTANT') {
                hideAssistantThinkingIndicator();
                let isSpeculative = false;
                try {
                    if (data.additionalModelFields) {
                        const additionalFields = JSON.parse(data.additionalModelFields);
                        isSpeculative = additionalFields.generationStage === "SPECULATIVE";
                        if (isSpeculative) {
                            console.log("Received speculative content");
                            displayAssistantText = true;
                        }
                        else {
                            displayAssistantText = false;
                        }
                    }
                } catch (e) {
                    console.error("Error parsing additionalModelFields:", e);
                }
            }
        }
        else if (data.type === 'AUDIO') {
            if (isStreaming) {
                showUserThinkingIndicator();
            }
        }
    });

    socket.on('textOutput', (data) => {
        console.log('Received text output:', data);

        if (role === 'USER') {
            transcriptionReceived = true;

            handleTextOutput({
                role: data.role,
                content: data.content
            });

            showAssistantThinkingIndicator();
        }
        else if (role === 'ASSISTANT') {
            if (displayAssistantText) {
                handleTextOutput({
                    role: data.role,
                    content: data.content
                });
            }
        }
    });

    socket.on('audioOutput', (data) => {
        if (data.content) {
            try {
                const audioData = base64ToFloat32Array(data.content);
                audioPlayer.playAudio(audioData);
            } catch (error) {
                console.error('Error processing audio data:', error);
            }
        }
    });

    socket.on('contentEnd', (data) => {
        console.log('Content end received:', data);

        if (data.type === 'TEXT') {
            if (role === 'USER') {
                hideUserThinkingIndicator();
                showAssistantThinkingIndicator();
            }
            else if (role === 'ASSISTANT') {
                hideAssistantThinkingIndicator();
            }

            if (data.stopReason && data.stopReason.toUpperCase() === 'END_TURN') {
                chatHistoryManager.endTurn();
            } else if (data.stopReason && data.stopReason.toUpperCase() === 'INTERRUPTED') {
                console.log("Interrupted by user");
                audioPlayer.bargeIn();
            }
        }
        else if (data.type === 'AUDIO') {
            if (isStreaming) {
                showUserThinkingIndicator();
            }
        }
    });

    socket.on('streamComplete', () => {
        if (isStreaming) {
            stopStreaming();
        }
        statusElement.textContent = "Microphone ready. Click Start to begin.";
        statusElement.className = "ready";
    });

    socket.on('connect', () => {
        statusElement.textContent = "Connected to server";
        statusElement.className = "connected";
        sessionInitialized = false;
    });

    socket.on('disconnect', () => {
        if (manualDisconnect) {
            manualDisconnect = false;
            statusElement.textContent = "Stopped. Click Start to begin new session.";
            statusElement.className = "ready";
            startButton.disabled = false;
            stopButton.disabled = true;
        } else {
            statusElement.textContent = "Disconnected from server";
            statusElement.className = "disconnected";
            startButton.disabled = true;
            stopButton.disabled = true;
        }
        sessionInitialized = false;
        hideUserThinkingIndicator();
        hideAssistantThinkingIndicator();
    });

    socket.on('error', (error) => {
        console.error("Server error:", error);
        statusElement.textContent = "Error: " + (error.message || JSON.stringify(error).substring(0, 100));
        statusElement.className = "error";
        hideUserThinkingIndicator();
        hideAssistantThinkingIndicator();
    });
}

// Button event listeners
startButton.addEventListener('click', startStreaming);
stopButton.addEventListener('click', stopStreaming);

// Initialize when page loads
document.addEventListener('DOMContentLoaded', initializeInterviewSession);
