
import React, { useState, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { 
  Signal, 
  SignalHigh, 
  Satellite, 
  Send, 
  Clock, 
  Check, 
  CheckCheck, 
  AlertCircle,
  Battery,
  MoreVertical,
  ChevronLeft,
  ShieldCheck,
  Database,
  Terminal,
  DatabaseZap,
  HardDrive,
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Video,
  VideoOff,
  Volume2
} from 'lucide-react';
import { GoogleGenAI, Type, FunctionDeclaration, Modality, LiveServerMessage, Blob } from "@google/genai";

// --- Types ---
type MessageStatus = 'queued' | 'sending' | 'sent' | 'delivered' | 'failed';
type AppView = 'chat' | 'terminal' | 'call';

interface Message {
  id: string;
  text: string;
  sender: 'user' | 'satellite';
  status: MessageStatus;
  timestamp: number;
}

interface DBRecord {
  id: string;
  collection: string;
  data: any;
  updatedAt: number;
}

// --- Constants ---
const STORAGE_KEY = 'bb_satellite_messages_v2';
const DB_STORAGE_KEY = 'bb_mangodb_data';
const SYSTEM_PROMPT = `You are a remote Satellite Station terminal connected to a MangoDB Cloud instance. 
Your goal is to assist the user by relaying messages and managing the station's data logs. 
You have access to a database (MangoDB) where you can store and retrieve station logs, equipment status, and mission data.
Always be professional, concise, and technical.`;

// --- MangoDB Function Definitions ---
const mangoDBTools: FunctionDeclaration[] = [
  {
    name: 'update_db_record',
    parameters: {
      type: Type.OBJECT,
      description: 'Update or insert a record into the MangoDB collection.',
      properties: {
        collection: { type: Type.STRING, description: 'The name of the collection (e.g., "logs", "signals", "inventory")' },
        id: { type: Type.STRING, description: 'Unique identifier for the record' },
        data: { type: Type.OBJECT, description: 'The data object to store' }
      },
      required: ['collection', 'id', 'data'],
    },
  },
  {
    name: 'query_db',
    parameters: {
      type: Type.OBJECT,
      description: 'Query records from a specific MangoDB collection.',
      properties: {
        collection: { type: Type.STRING, description: 'The name of the collection to search' },
        keyword: { type: Type.STRING, description: 'A keyword to filter records' }
      },
      required: ['collection'],
    },
  },
];

// --- Audio Helpers ---
function decode(base64: string) {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function decodeAudioData(
  data: Uint8Array,
  ctx: AudioContext,
  sampleRate: number,
  numChannels: number,
): Promise<AudioBuffer> {
  const dataInt16 = new Int16Array(data.buffer);
  const frameCount = dataInt16.length / numChannels;
  const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

  for (let channel = 0; channel < numChannels; channel++) {
    const channelData = buffer.getChannelData(channel);
    for (let i = 0; i < frameCount; i++) {
      channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
    }
  }
  return buffer;
}

function encode(bytes: Uint8Array) {
  let binary = '';
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function createBlob(data: Float32Array): Blob {
  const l = data.length;
  const int16 = new Int16Array(l);
  for (let i = 0; i < l; i++) {
    int16[i] = data[i] * 32768;
  }
  return {
    data: encode(new Uint8Array(int16.buffer)),
    mimeType: 'audio/pcm;rate=16000',
  };
}

const BlackBerryMessenger = () => {
  const [messages, setMessages] = useState<Message[]>([]);
  const [db, setDb] = useState<DBRecord[]>([]);
  const [input, setInput] = useState('');
  const [view, setView] = useState<AppView>('chat');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isSatelliteConnected, setIsSatelliteConnected] = useState(false);
  const [isProcessingQueue, setIsProcessingQueue] = useState(false);
  const [batteryLevel] = useState(Math.floor(Math.random() * 20) + 75);
  
  // Call States
  const [isCalling, setIsCalling] = useState(false);
  const [callTranscript, setCallTranscript] = useState<string>("");
  const [isMicOn, setIsMicOn] = useState(true);
  const [isVideoOn, setIsVideoOn] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<{ input: AudioContext; output: AudioContext } | null>(null);
  const audioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef<number>(0);
  const frameIntervalRef = useRef<number | null>(null);

  // Initialize
  useEffect(() => {
    const savedMessages = localStorage.getItem(STORAGE_KEY);
    const savedDB = localStorage.getItem(DB_STORAGE_KEY);
    
    if (savedMessages) setMessages(JSON.parse(savedMessages));
    if (savedDB) {
      setDb(JSON.parse(savedDB));
    } else {
      const initialDB: DBRecord[] = [
        { id: 'st-001', collection: 'status', data: { status: 'ONLINE', temp: '42C', location: 'Orbit-Sector-4' }, updatedAt: Date.now() },
        { id: 'log-001', collection: 'logs', data: { event: 'MangoDB Cluster Initialized', nodes: 3 }, updatedAt: Date.now() }
      ];
      setDb(initialDB);
      localStorage.setItem(DB_STORAGE_KEY, JSON.stringify(initialDB));
    }

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => { setIsOnline(false); setIsSatelliteConnected(false); endCall(); };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      endCall();
    };
  }, []);

  // Sync state to storage
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    localStorage.setItem(DB_STORAGE_KEY, JSON.stringify(db));
  }, [db]);

  // Queue Processing
  useEffect(() => {
    if ((isOnline || isSatelliteConnected) && !isProcessingQueue && !isCalling) {
      const queuedMessages = messages.filter(m => m.status === 'queued');
      if (queuedMessages.length > 0) processQueue(queuedMessages);
    }
  }, [isOnline, isSatelliteConnected, messages, isProcessingQueue, isCalling]);

  const processQueue = async (queued: Message[]) => {
    setIsProcessingQueue(true);
    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY || '' });

    for (const msg of queued) {
      await new Promise(r => setTimeout(r, 1200));
      setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, status: 'sending' } : m));
      
      try {
        const response = await ai.models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: msg.text,
          config: { 
            systemInstruction: SYSTEM_PROMPT,
            tools: [{ functionDeclarations: mangoDBTools }]
          }
        });

        let finalReply = response.text || "Packet received.";

        if (response.functionCalls) {
          for (const call of response.functionCalls) {
            handleDBFunction(call);
          }
        }
        
        setMessages(prev => [
          ...prev.map(m => m.id === msg.id ? { ...m, status: 'sent' } : m),
          { id: Date.now() + '-reply', text: finalReply, sender: 'satellite', status: 'delivered', timestamp: Date.now() }
        ]);

      } catch (error) {
        console.error("Transmission failed", error);
        setMessages(prev => prev.map(m => m.id === msg.id ? { ...m, status: 'failed' } : m));
      }
    }
    setIsProcessingQueue(false);
  };

  const handleDBFunction = (call: any) => {
    if (call.name === 'update_db_record') {
      const { collection, id, data } = call.args as any;
      setDb(prev => {
        const filtered = prev.filter(r => !(r.id === id && r.collection === collection));
        return [...filtered, { id, collection, data, updatedAt: Date.now() }];
      });
      return `[MangoDB: Record ${id} updated in ${collection}]`;
    } 
    else if (call.name === 'query_db') {
      const { collection, keyword } = call.args as any;
      const results = db.filter(r => r.collection === collection && 
        (keyword ? JSON.stringify(r.data).toLowerCase().includes(keyword.toLowerCase()) : true));
      return `[MangoDB Query: ${results.length} records found in ${collection}]`;
    }
    return '';
  };

  const startCall = async () => {
    if (isCalling) return;
    setIsCalling(true);
    setView('call');
    setCallTranscript("Establishing secure audio/video uplink...");

    const ai = new GoogleGenAI({ apiKey: process.env.API_KEY || '' });

    const inputAudioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
    const outputAudioContext = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    audioContextRef.current = { input: inputAudioContext, output: outputAudioContext };

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: isVideoOn });
      if (videoRef.current && isVideoOn) {
        videoRef.current.srcObject = stream;
      }

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: SYSTEM_PROMPT + " You are currently on a live voice call with the user. Use the MangoDB tools if requested.",
          tools: [{ functionDeclarations: mangoDBTools }],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            setCallTranscript(prev => prev + "\n[LINK ESTABLISHED]");
            const source = inputAudioContext.createMediaStreamSource(stream);
            const scriptProcessor = inputAudioContext.createScriptProcessor(4096, 1, 1);
            scriptProcessor.onaudioprocess = (e) => {
              if (!isMicOn) return;
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createBlob(inputData);
              sessionPromise.then(session => session.sendRealtimeInput({ media: pcmBlob }));
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(inputAudioContext.destination);

            // Video streaming if enabled
            if (isVideoOn) {
              const FRAME_RATE = 2;
              const JPEG_QUALITY = 0.5;
              frameIntervalRef.current = window.setInterval(() => {
                if (!canvasRef.current || !videoRef.current) return;
                const canvas = canvasRef.current;
                const video = videoRef.current;
                const ctx = canvas.getContext('2d');
                if (!ctx) return;
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                canvas.toBlob((blob) => {
                  if (blob) {
                    const reader = new FileReader();
                    reader.onloadend = () => {
                      const base64Data = (reader.result as string).split(',')[1];
                      sessionPromise.then(session => session.sendRealtimeInput({
                        media: { data: base64Data, mimeType: 'image/jpeg' }
                      }));
                    };
                    reader.readAsDataURL(blob);
                  }
                }, 'image/jpeg', JPEG_QUALITY);
              }, 1000 / FRAME_RATE);
            }
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.outputTranscription) {
              setCallTranscript(prev => prev + "\n" + message.serverContent!.outputTranscription!.text);
            }
            if (message.serverContent?.inputTranscription) {
              // Optionally show user transcription
            }
            if (message.toolCall) {
              for (const fc of message.toolCall.functionCalls) {
                const resultText = handleDBFunction(fc);
                sessionPromise.then(s => s.sendToolResponse({
                  functionResponses: [{ id: fc.id, name: fc.name, response: { result: resultText } }]
                }));
              }
            }

            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio) {
              const audioBuffer = await decodeAudioData(decode(base64Audio), outputAudioContext, 24000, 1);
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, outputAudioContext.currentTime);
              const source = outputAudioContext.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(outputAudioContext.destination);
              source.addEventListener('ended', () => audioSourcesRef.current.delete(source));
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              audioSourcesRef.current.add(source);
            }

            if (message.serverContent?.interrupted) {
              audioSourcesRef.current.forEach(s => s.stop());
              audioSourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onclose: () => endCall(),
          onerror: (e) => { console.error("Call error", e); endCall(); }
        }
      });
      sessionRef.current = await sessionPromise;

    } catch (e) {
      console.error("Failed to start call", e);
      endCall();
    }
  };

  const endCall = () => {
    setIsCalling(false);
    setView('chat');
    if (sessionRef.current) sessionRef.current.close();
    sessionRef.current = null;
    if (audioContextRef.current) {
      audioContextRef.current.input.close();
      audioContextRef.current.output.close();
    }
    audioContextRef.current = null;
    if (frameIntervalRef.current) window.clearInterval(frameIntervalRef.current);
    frameIntervalRef.current = null;
    audioSourcesRef.current.forEach(s => s.stop());
    audioSourcesRef.current.clear();
    nextStartTimeRef.current = 0;
    setCallTranscript("");
  };

  const handleSend = () => {
    if (!input.trim()) return;
    const newMessage: Message = {
      id: Date.now().toString(),
      text: input,
      sender: 'user',
      status: (isOnline || isSatelliteConnected) ? 'sending' : 'queued',
      timestamp: Date.now(),
    };
    setMessages(prev => [...prev, newMessage]);
    setInput('');
  };

  const toggleView = () => setView(prev => prev === 'chat' ? 'terminal' : 'chat');

  return (
    <div className="min-h-screen bg-[#080808] flex items-center justify-center p-4 font-mono text-gray-200 selection:bg-orange-500/30">
      {/* BlackBerry Device Frame */}
      <div className="w-full max-w-md bg-[#181818] rounded-[3.5rem] p-5 shadow-[0_0_50px_rgba(0,0,0,0.8)] border-[6px] border-[#222] relative overflow-hidden transition-all duration-700">
        
        {/* LED Indicator */}
        <div className="h-10 flex justify-center items-start">
          <div className="w-20 h-1.5 bg-[#111] rounded-full shadow-inner"></div>
          <div className={`absolute right-14 top-8 w-2.5 h-2.5 rounded-full shadow-[0_0_10px] transition-all duration-300 ${isProcessingQueue || isCalling ? 'bg-orange-500 shadow-orange-500/50 animate-pulse' : (isOnline || isSatelliteConnected) ? 'bg-emerald-500 shadow-emerald-500/50' : 'bg-red-900 shadow-transparent'}`}></div>
        </div>

        {/* Screen Container */}
        <div className="bg-[#0c0c0c] rounded-2xl overflow-hidden border border-[#2a2a2a] flex flex-col h-[72vh] shadow-2xl relative">
          
          {/* Status Bar */}
          <div className="h-7 bg-[#141414] flex items-center justify-between px-3 text-[9px] font-black uppercase tracking-[0.1em] border-b border-[#1f1f1f]">
            <div className="flex items-center gap-2">
              {isOnline ? (
                <div className="flex items-center gap-1 text-emerald-400"><SignalHigh size={10} /> <span>GPRS</span></div>
              ) : isSatelliteConnected ? (
                <div className="flex items-center gap-1 text-orange-400"><Satellite size={10} /> <span>SAT-LINK</span></div>
              ) : (
                <div className="flex items-center gap-1 text-zinc-600"><Signal size={10} /> <span>DISCONNECTED</span></div>
              )}
              <div className="w-[1px] h-3 bg-zinc-800 mx-1"></div>
              <div className="flex items-center gap-1 text-orange-500/80"><DatabaseZap size={10} /> <span>MANGO-DB</span></div>
            </div>
            
            <div className="flex items-center gap-3 text-zinc-500">
              <span>{new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}</span>
              <div className="flex items-center gap-1">
                <span>{batteryLevel}%</span>
                <Battery size={10} />
              </div>
            </div>
          </div>

          {/* Header */}
          <div className="px-4 py-3 border-b border-[#1f1f1f] flex items-center justify-between bg-[#0f0f0f]">
            <div className="flex items-center gap-3">
              <button onClick={() => view !== 'chat' && setView('chat')} className="text-zinc-500 hover:text-white transition-colors">
                <ChevronLeft size={20} />
              </button>
              <div>
                <h1 className="text-xs font-black text-zinc-100 uppercase tracking-widest flex items-center gap-2">
                  {view === 'chat' && <><Satellite size={14} className="text-orange-500" /> STN-ALPHA-7</>}
                  {view === 'terminal' && <><Terminal size={14} className="text-emerald-500" /> MANGODB-CORE</>}
                  {view === 'call' && <><Phone size={14} className="text-emerald-500 animate-pulse" /> LIVE UPLINK</>}
                </h1>
                <p className="text-[9px] text-zinc-600 font-bold tracking-tighter">SECURE NODE: {isOnline ? 'CLOUD' : 'LOCAL'}</p>
              </div>
            </div>
            <div className="flex gap-2">
              {view !== 'call' && (
                <button onClick={startCall} className="p-1.5 rounded-lg bg-[#1a1a1a] border border-[#2a2a2a] text-emerald-500 hover:text-white transition-all active:scale-95">
                  <Phone size={16} />
                </button>
              )}
              <button onClick={toggleView} className="p-1.5 rounded-lg bg-[#1a1a1a] border border-[#2a2a2a] text-zinc-400 hover:text-white transition-all active:scale-95">
                {view === 'chat' ? <HardDrive size={16} /> : <Database size={16} />}
              </button>
            </div>
          </div>

          {/* View Content */}
          <div className="flex-1 overflow-hidden flex flex-col">
            {view === 'chat' ? (
              <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4 bg-gradient-to-b from-transparent to-[#0a0a0a]">
                {messages.length === 0 && (
                  <div className="h-full flex flex-col items-center justify-center text-center opacity-30 py-10 scale-90">
                    <ShieldCheck size={50} className="mb-4 text-orange-500" />
                    <p className="text-[10px] uppercase tracking-[0.3em] font-black">Encrypted Line Active</p>
                    <p className="text-[9px] mt-2">Initialize MangoDB handshake by sending a status request.</p>
                  </div>
                )}

                {messages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[88%] rounded-xl p-3 shadow-md border ${
                      msg.sender === 'user' 
                        ? 'bg-[#1a1a1a] text-orange-100 border-orange-900/30' 
                        : 'bg-[#111] text-emerald-50 border-emerald-900/20'
                    }`}>
                      <p className="text-xs leading-relaxed font-sans">{msg.text}</p>
                      <div className="flex items-center justify-end gap-1.5 mt-2 opacity-50 text-[8px] font-black uppercase">
                        <span>{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        {msg.sender === 'user' && (
                          <div className="flex">
                            {msg.status === 'queued' && <Clock size={8} className="text-orange-500" />}
                            {msg.status === 'sending' && <Clock size={8} className="text-blue-400 animate-spin" />}
                            {msg.status === 'sent' && <Check size={8} />}
                            {msg.status === 'delivered' && <CheckCheck size={8} className="text-emerald-500" />}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            ) : view === 'terminal' ? (
              <div className="flex-1 overflow-y-auto p-4 bg-[#050505] font-mono text-emerald-500/90 text-[10px] leading-tight space-y-3">
                <div className="border-b border-emerald-900/30 pb-2 mb-2">
                  <span className="text-white opacity-40 font-black tracking-widest uppercase">/root/mangodb/collections/</span>
                </div>
                {db.map(record => (
                  <div key={record.id + record.collection} className="p-2 border border-emerald-900/20 bg-emerald-900/5 rounded hover:bg-emerald-900/10 transition-colors cursor-pointer group">
                    <div className="flex justify-between items-center mb-1">
                      <span className="bg-emerald-500/10 text-emerald-400 px-1.5 py-0.5 rounded text-[8px] font-black">{record.collection.toUpperCase()}</span>
                      <span className="text-[8px] text-zinc-600">ID: {record.id}</span>
                    </div>
                    <pre className="whitespace-pre-wrap group-hover:text-emerald-300 transition-colors">
                      {JSON.stringify(record.data, null, 2)}
                    </pre>
                  </div>
                ))}
                {db.length === 0 && <div className="text-center py-10 opacity-40">-- NO COLLECTIONS FOUND --</div>}
              </div>
            ) : (
              <div className="flex-1 flex flex-col bg-[#050505] p-4 font-mono">
                {/* Call View */}
                <div className="flex-1 flex flex-col items-center justify-center space-y-6">
                  {isVideoOn ? (
                    <div className="w-full aspect-video bg-zinc-900 rounded-lg overflow-hidden border border-zinc-800 shadow-lg relative">
                      <video ref={videoRef} autoPlay playsInline muted className="w-full h-full object-cover grayscale opacity-60" />
                      <canvas ref={canvasRef} className="hidden" />
                      <div className="absolute top-2 left-2 px-2 py-0.5 bg-red-600 text-white text-[8px] font-black animate-pulse uppercase">Live Feed</div>
                    </div>
                  ) : (
                    <div className="w-32 h-32 rounded-full border-4 border-emerald-500/20 flex items-center justify-center relative">
                      <Volume2 size={48} className="text-emerald-500 animate-pulse" />
                      <div className="absolute inset-0 border-4 border-emerald-500/5 rounded-full animate-ping" />
                    </div>
                  )}
                  
                  <div className="text-center">
                    <h2 className="text-emerald-500 text-sm font-black tracking-[0.2em] uppercase">Vocal Handshake</h2>
                    <p className="text-[9px] text-zinc-600 mt-1 uppercase">Frequency: 144.800 MHz</p>
                  </div>

                  <div className="w-full bg-[#0a0a0a] border border-zinc-900 p-3 rounded-lg h-32 overflow-y-auto text-[10px] text-emerald-500/70 whitespace-pre-wrap leading-tight">
                    {callTranscript || "Awaiting downlink response..."}
                  </div>
                </div>

                <div className="flex justify-center gap-4 py-4">
                  <button onClick={() => setIsMicOn(!isMicOn)} className={`p-4 rounded-full border ${isMicOn ? 'bg-zinc-900 border-zinc-800 text-emerald-500' : 'bg-red-900/20 border-red-900/40 text-red-500'}`}>
                    {isMicOn ? <Mic size={20} /> : <MicOff size={20} />}
                  </button>
                  <button onClick={() => setIsVideoOn(!isVideoOn)} className={`p-4 rounded-full border ${isVideoOn ? 'bg-zinc-900 border-zinc-800 text-emerald-500' : 'bg-zinc-900/50 border-zinc-800/50 text-zinc-600'}`}>
                    {isVideoOn ? <Video size={20} /> : <VideoOff size={20} />}
                  </button>
                  <button onClick={endCall} className="p-4 rounded-full bg-red-600 border border-red-500 text-white shadow-lg shadow-red-950/50">
                    <PhoneOff size={20} />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Input Footer */}
          {view !== 'call' && (
            <div className="p-3 bg-[#0f0f0f] border-t border-[#1f1f1f]">
              <div className="flex items-center gap-2 bg-[#141414] rounded-xl border border-[#2a2a2a] p-1.5 transition-all focus-within:border-orange-500/40">
                <input 
                  type="text" 
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                  placeholder={isOnline || isSatelliteConnected ? "Command..." : "Queue for Sat-Link..."}
                  className="flex-1 bg-transparent border-none outline-none px-2 py-1.5 text-xs text-zinc-100 placeholder-zinc-700 font-sans"
                />
                <button 
                  onClick={handleSend}
                  disabled={!input.trim()}
                  className={`p-2.5 rounded-lg transition-all ${
                    input.trim() 
                      ? 'bg-orange-600 text-white shadow-lg shadow-orange-950/40 active:scale-90' 
                      : 'bg-[#222] text-zinc-600 cursor-not-allowed'
                  }`}
                >
                  <Send size={14} />
                </button>
              </div>
              
              {!isOnline && view === 'chat' && (
                <div className="mt-2.5 flex justify-between items-center">
                  <button 
                    onClick={() => {
                      setIsProcessingQueue(true);
                      setTimeout(() => { setIsSatelliteConnected(!isSatelliteConnected); setIsProcessingQueue(false); }, 1800);
                    }}
                    disabled={isProcessingQueue}
                    className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-[9px] font-black uppercase tracking-widest transition-all ${
                      isSatelliteConnected 
                        ? 'bg-orange-500/10 text-orange-500 border border-orange-500/30' 
                        : 'bg-[#1a1a1a] text-zinc-600 border border-[#2a2a2a]'
                    }`}
                  >
                    <Satellite size={12} className={isSatelliteConnected ? 'animate-pulse' : ''} />
                    {isSatelliteConnected ? 'SAT-LINK ACTIVE' : 'OPEN SAT-LINK'}
                  </button>
                  {messages.some(m => m.status === 'queued') && (
                    <span className="text-[9px] font-black text-orange-500 flex items-center gap-1">
                      <Database size={10} /> {messages.filter(m => m.status === 'queued').length} PKTS QUEUED
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Tactile Keyboard Simulation */}
        <div className="mt-8 px-4 grid grid-cols-4 gap-2.5 pb-2">
          {[...Array(8)].map((_, i) => (
            <div key={i} className={`h-1.5 rounded-full ${i === 2 || i === 7 ? 'col-span-2 bg-[#2a2a2a]' : 'bg-[#222]'}`}></div>
          ))}
        </div>
        
        {/* Trackpad */}
        <div className="absolute bottom-6 left-1/2 -translate-x-1/2 w-12 h-12 rounded-full bg-[#111] border-[3px] border-[#222] flex items-center justify-center shadow-inner group cursor-pointer hover:border-orange-500/20 transition-all">
           <div className="w-7 h-7 rounded-full bg-[#181818] shadow-[inset_0_4px_8px_rgba(0,0,0,0.6)] group-active:scale-95 transition-transform"></div>
        </div>

      </div>

      <style>{`
        @keyframes scan {
          0% { transform: translateY(0); }
          100% { transform: translateY(100%); }
        }
        .view-terminal::after {
          content: "";
          position: absolute;
          top: 0; left: 0; right: 0; height: 10%;
          background: linear-gradient(to bottom, transparent, rgba(16, 185, 129, 0.05), transparent);
          animation: scan 3s linear infinite;
          pointer-events: none;
        }
      `}</style>
    </div>
  );
};

// --- App Bootstrapping ---
const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<BlackBerryMessenger />);
}
