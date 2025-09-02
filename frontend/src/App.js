import React, { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import './App.css';

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
const API = `${BACKEND_URL}/api`;

// Voice Assistant Components
const VoiceAssistant = () => {
  const [isListening, setIsListening] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [messages, setMessages] = useState([]);
  const [currentSession, setCurrentSession] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [systemOutput, setSystemOutput] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  
  // Refs for WebRTC
  const peerConnectionRef = useRef(null);
  const dataChannelRef = useRef(null);
  const audioElementRef = useRef(null);
  const localStreamRef = useRef(null);
  const audioContextRef = useRef(null);
  const analyserRef = useRef(null);
  const animationFrameRef = useRef(null);

  // Initialize audio visualization
  const setupAudioVisualization = useCallback(() => {
    if (!localStreamRef.current) return;
    
    audioContextRef.current = new (window.AudioContext || window.webkitAudioContext)();
    analyserRef.current = audioContextRef.current.createAnalyser();
    const source = audioContextRef.current.createMediaStreamSource(localStreamRef.current);
    source.connect(analyserRef.current);
    
    analyserRef.current.fftSize = 256;
    const bufferLength = analyserRef.current.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    
    const updateAudioLevel = () => {
      if (!analyserRef.current) return;
      
      analyserRef.current.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b) / bufferLength;
      setAudioLevel(average / 255);
      
      animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    };
    
    updateAudioLevel();
  }, []);

  // WebRTC Audio Chat Implementation
  const initializeVoiceChat = async () => {
    try {
      setIsLoading(true);
      
      // Get session token from backend
      const tokenResponse = await axios.post(`${API}/realtime/session`);
      if (!tokenResponse.data.client_secret?.value) {
        throw new Error('Session token alınamadı');
      }

      // Create peer connection
      peerConnectionRef.current = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
      });

      // Setup audio element
      if (!audioElementRef.current) {
        audioElementRef.current = document.createElement('audio');
        audioElementRef.current.autoplay = true;
        document.body.appendChild(audioElementRef.current);
      }

      // Handle incoming audio stream
      peerConnectionRef.current.ontrack = (event) => {
        audioElementRef.current.srcObject = event.streams[0];
        setIsConnected(true);
      };

      // Setup local audio
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      
      localStreamRef.current = stream;
      setupAudioVisualization();
      
      stream.getTracks().forEach(track => {
        peerConnectionRef.current.addTrack(track, stream);
      });

      // Setup data channel for events
      dataChannelRef.current = peerConnectionRef.current.createDataChannel('oai-events');
      dataChannelRef.current.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          handleRealtimeEvent(data);
        } catch (e) {
          console.log('Realtime event:', event.data);
        }
      };

      // Create offer and negotiate
      const offer = await peerConnectionRef.current.createOffer();
      await peerConnectionRef.current.setLocalDescription(offer);

      const negotiateResponse = await axios.post(`${API}/realtime/negotiate`, offer.sdp, {
        headers: { 'Content-Type': 'application/sdp' }
      });

      const answer = {
        type: 'answer',
        sdp: negotiateResponse.data.sdp
      };

      await peerConnectionRef.current.setRemoteDescription(answer);
      
      setIsConnected(true);
      setIsLoading(false);
      
    } catch (error) {
      console.error('Voice chat başlatılamadı:', error);
      setIsLoading(false);
      addMessage('system', `Hata: ${error.message}`);
    }
  };

  // Handle realtime events from OpenAI
  const handleRealtimeEvent = (event) => {
    switch (event.type) {
      case 'conversation.item.created':
        if (event.item.role === 'assistant') {
          addMessage('assistant', event.item.content?.[0]?.text || 'Ses yanıtı');
        }
        break;
      case 'response.audio_transcript.done':
        addMessage('assistant', event.transcript);
        break;
      case 'conversation.item.input_audio_transcription.completed':
        addMessage('user', event.transcript);
        break;
      default:
        console.log('Realtime event:', event);
    }
  };

  // Toggle listening state
  const toggleListening = () => {
    if (!isConnected) {
      initializeVoiceChat();
      return;
    }
    
    setIsListening(!isListening);
    
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach(track => {
        track.enabled = !isListening;
      });
    }
  };

  // Stop voice chat
  const stopVoiceChat = () => {
    if (peerConnectionRef.current) {
      peerConnectionRef.current.close();
      peerConnectionRef.current = null;
    }
    
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach(track => track.stop());
      localStreamRef.current = null;
    }
    
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }
    
    setIsConnected(false);
    setIsListening(false);
    setAudioLevel(0);
  };

  // Create new conversation session
  const createNewConversation = async () => {
    try {
      const response = await axios.post(`${API}/conversations`, null, {
        params: { title: `Konuşma ${new Date().toLocaleString('tr-TR')}` }
      });
      setCurrentSession(response.data);
      setMessages([]);
      loadConversations();
    } catch (error) {
      console.error('Yeni konuşma oluşturulamadı:', error);
    }
  };

  // Load conversations
  const loadConversations = async () => {
    try {
      const response = await axios.get(`${API}/conversations`);
      setConversations(response.data);
    } catch (error) {
      console.error('Konuşmalar yüklenemedi:', error);
    }
  };

  // Add message to conversation
  const addMessage = async (role, content, metadata = {}) => {
    const newMessage = {
      id: Date.now().toString(),
      role,
      content,
      timestamp: new Date(),
      metadata
    };
    
    setMessages(prev => [...prev, newMessage]);
    
    if (currentSession) {
      try {
        await axios.post(`${API}/conversations/${currentSession.id}/messages`, null, {
          params: { role, content },
          data: { metadata }
        });
      } catch (error) {
        console.error('Mesaj kaydedilemedi:', error);
      }
    }
  };

  // Execute system command
  const executeCommand = async (command) => {
    try {
      const response = await axios.post(`${API}/system/command`, { command });
      setSystemOutput(`Komut: ${command}\n${response.data.output}\n${response.data.error}`);
      addMessage('system', `Komut çalıştırıldı: ${command}`, { 
        command, 
        output: response.data.output,
        success: response.data.success 
      });
    } catch (error) {
      setSystemOutput(`Hata: ${error.message}`);
    }
  };

  // Load initial data
  useEffect(() => {
    loadConversations();
    createNewConversation();
    
    return () => {
      stopVoiceChat();
    };
  }, []);

  return (
    <div className="min-h-screen bg-gradient-to-br from-purple-900 via-blue-900 to-indigo-900 text-white">
      {/* Header */}
      <div className="bg-black/20 backdrop-blur-sm border-b border-white/10">
        <div className="container mx-auto px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-4">
              <div className="w-10 h-10 bg-gradient-to-r from-purple-500 to-blue-500 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M7 4a3 3 0 016 0v4a3 3 0 11-6 0V4zm4 10.93A7.001 7.001 0 0017 8a1 1 0 10-2 0A5 5 0 015 8a1 1 0 00-2 0 7.001 7.001 0 006 6.93V17H6a1 1 0 100 2h8a1 1 0 100-2h-3v-2.07z" clipRule="evenodd" />
                </svg>
              </div>
              <div>
                <h1 className="text-xl font-bold">Sesli Asistan</h1>
                <p className="text-sm text-gray-300">Bilgisayar Kontrolü ve AI Desteği</p>
              </div>
            </div>
            
            <div className="flex items-center space-x-4">
              <div className={`px-3 py-1 rounded-full text-xs ${
                isConnected ? 'bg-green-500/20 text-green-300' : 'bg-red-500/20 text-red-300'
              }`}>
                {isConnected ? 'Bağlı' : 'Bağlı Değil'}
              </div>
              
              <button
                onClick={createNewConversation}
                className="px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded-lg transition-colors"
              >
                Yeni Konuşma
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-6 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          {/* Sidebar - Conversations */}
          <div className="lg:col-span-1">
            <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6">
              <h3 className="text-lg font-semibold mb-4">Konuşmalar</h3>
              <div className="space-y-2">
                {conversations.map((conv) => (
                  <div
                    key={conv.id}
                    className={`p-3 rounded-lg cursor-pointer transition-colors ${
                      currentSession?.id === conv.id 
                        ? 'bg-purple-600/40' 
                        : 'bg-white/5 hover:bg-white/10'
                    }`}
                    onClick={() => setCurrentSession(conv)}
                  >
                    <div className="text-sm font-medium truncate">{conv.title}</div>
                    <div className="text-xs text-gray-400">{conv.message_count} mesaj</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Main Content */}
          <div className="lg:col-span-3">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
              {/* Voice Control */}
              <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6">
                <h3 className="text-lg font-semibold mb-6">Ses Kontrolü</h3>
                
                {/* Audio Visualization */}
                <div className="flex justify-center mb-6">
                  <div className="relative">
                    <div 
                      className={`w-32 h-32 rounded-full border-4 transition-all duration-300 ${
                        isListening 
                          ? 'border-green-400 bg-green-400/20' 
                          : 'border-purple-400 bg-purple-400/20'
                      }`}
                      style={{
                        transform: `scale(${1 + audioLevel * 0.3})`,
                        boxShadow: `0 0 ${audioLevel * 30}px ${
                          isListening ? 'rgba(74, 222, 128, 0.5)' : 'rgba(168, 85, 247, 0.5)'
                        }`
                      }}
                    >
                      <div className="absolute inset-0 flex items-center justify-center">
                        <svg className="w-12 h-12" fill="currentColor" viewBox="0 0 20 20">
                          <path fillRule="evenodd" d="M7 4a3 3 0 016 0v4a3 3 0 11-6 0V4zm4 10.93A7.001 7.001 0 0017 8a1 1 0 10-2 0A5 5 0 015 8a1 1 0 00-2 0 7.001 7.001 0 006 6.93V17H6a1 1 0 100 2h8a1 1 0 100-2h-3v-2.07z" clipRule="evenodd" />
                        </svg>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Control Buttons */}
                <div className="flex justify-center space-x-4 mb-6">
                  <button
                    onClick={toggleListening}
                    disabled={isLoading}
                    className={`px-6 py-3 rounded-xl font-semibold transition-all ${
                      isLoading
                        ? 'bg-gray-600 cursor-not-allowed'
                        : isListening
                        ? 'bg-red-600 hover:bg-red-700'
                        : 'bg-green-600 hover:bg-green-700'
                    }`}
                  >
                    {isLoading ? 'Bağlanıyor...' : isListening ? 'Durdur' : 'Dinlemeye Başla'}
                  </button>
                  
                  {isConnected && (
                    <button
                      onClick={stopVoiceChat}
                      className="px-6 py-3 bg-gray-600 hover:bg-gray-700 rounded-xl font-semibold transition-colors"
                    >
                      Bağlantıyı Kes
                    </button>
                  )}
                </div>

                {/* Quick Commands */}
                <div className="space-y-2">
                  <h4 className="text-sm font-semibold text-gray-300">Hızlı Komutlar</h4>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => executeCommand('dir')}
                      className="p-2 bg-blue-600/30 hover:bg-blue-600/50 rounded-lg text-xs transition-colors"
                    >
                      Dosyaları Listele
                    </button>
                    <button
                      onClick={() => executeCommand('date')}
                      className="p-2 bg-blue-600/30 hover:bg-blue-600/50 rounded-lg text-xs transition-colors"
                    >
                      Tarih/Saat
                    </button>
                  </div>
                </div>
              </div>

              {/* Messages */}
              <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6">
                <h3 className="text-lg font-semibold mb-4">Konuşma Geçmişi</h3>
                <div className="h-96 overflow-y-auto space-y-4">
                  {messages.map((message) => (
                    <div
                      key={message.id}
                      className={`p-3 rounded-lg ${
                        message.role === 'user'
                          ? 'bg-purple-600/30 ml-8'
                          : message.role === 'assistant'
                          ? 'bg-blue-600/30 mr-8'
                          : 'bg-gray-600/30'
                      }`}
                    >
                      <div className="text-xs text-gray-300 mb-1 capitalize">
                        {message.role === 'user' ? 'Sen' : 
                         message.role === 'assistant' ? 'Asistan' : 'Sistem'}
                      </div>
                      <div className="text-sm">{message.content}</div>
                      <div className="text-xs text-gray-400 mt-1">
                        {new Date(message.timestamp).toLocaleTimeString('tr-TR')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* System Output */}
            {systemOutput && (
              <div className="mt-8 bg-black/30 backdrop-blur-sm rounded-xl p-6">
                <h3 className="text-lg font-semibold mb-4">Sistem Çıktısı</h3>
                <pre className="text-sm text-green-400 whitespace-pre-wrap overflow-x-auto">
                  {systemOutput}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

function App() {
  return <VoiceAssistant />;
}

export default App;