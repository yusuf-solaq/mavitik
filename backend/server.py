from fastapi import FastAPI, APIRouter, HTTPException, File, UploadFile, Response
from fastapi.responses import JSONResponse
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from motor.motor_asyncio import AsyncIOMotorClient
import os
import logging
import subprocess
import json
from pathlib import Path
from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any
import uuid
from datetime import datetime, timezone
import asyncio

# Load environment variables
ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# MongoDB connection
mongo_url = os.environ['MONGO_URL']
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ['DB_NAME']]

# Create the main app
app = FastAPI()

# Create a router with the /api prefix
api_router = APIRouter(prefix="/api")

# Import and setup OpenAI Realtime Voice
try:
    from emergentintegrations.llm.openai import OpenAIChatRealtime
    
    # Get Emergent LLM Key
    emergent_key = os.environ.get('EMERGENT_LLM_KEY', 'sk-emergent-2FdB4C491D638B4865')
    
    # Initialize OpenAI Realtime Chat
    chat_realtime = OpenAIChatRealtime(api_key=emergent_key)
    
    # Register realtime router - TEMPORARILY DISABLED DUE TO API KEY ISSUE
    # realtime_router = APIRouter()
    # OpenAIChatRealtime.register_openai_realtime_router(realtime_router, chat_realtime)
    # api_router.include_router(realtime_router)
    
    print("⚠️ OpenAI Realtime temporarily disabled - API key configuration issue")
    
except ImportError as e:
    logging.error(f"Failed to import OpenAI Realtime: {e}")
    chat_realtime = None

# Temporary Text Chat endpoint for testing
@api_router.post("/chat/text")
async def text_chat(message: str):
    """Temporary text chat endpoint while fixing realtime"""
    try:
        # This is a simple echo for now - will integrate with proper LLM later
        return {
            "success": True,
            "response": f"Echo: {message}",
            "note": "Realtime voice is temporarily disabled. Working on fix."
        }
    except Exception as e:
        return {"success": False, "error": str(e)}

# Models
class SystemCommand(BaseModel):
    command: str
    working_directory: Optional[str] = None

class SystemCommandResponse(BaseModel):
    success: bool
    output: str
    error: str = ""
    exit_code: int

class FileOperation(BaseModel):
    path: str
    content: Optional[str] = None
    operation: str  # read, write, create, delete, list

class FileOperationResponse(BaseModel):
    success: bool
    content: Optional[str] = None
    files: Optional[List[str]] = None
    error: str = ""

class ConversationMessage(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    session_id: str
    role: str  # user, assistant, system
    content: str
    timestamp: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    metadata: Optional[Dict[str, Any]] = None

class ConversationSession(BaseModel):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    title: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    updated_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))
    message_count: int = 0

# Basic API endpoints
@api_router.get("/")
async def root():
    return {"message": "Sesli Asistan API"}

@api_router.get("/health")
async def health_check():
    return {
        "status": "healthy",
        "realtime_available": chat_realtime is not None,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }

# System Access Endpoints
@api_router.post("/system/command", response_model=SystemCommandResponse)
async def execute_system_command(command_data: SystemCommand):
    """Execute system commands with safety restrictions"""
    try:
        # Basic security: block dangerous commands
        dangerous_commands = ['rm -rf', 'format', 'del /f', 'shutdown', 'reboot', 'mkfs']
        if any(danger in command_data.command.lower() for danger in dangerous_commands):
            raise HTTPException(status_code=403, detail="Komut güvenlik nedeniyle engellenmiştir")
        
        # Execute command
        result = subprocess.run(
            command_data.command,
            shell=True,
            capture_output=True,
            text=True,
            cwd=command_data.working_directory,
            timeout=30  # 30 second timeout
        )
        
        return SystemCommandResponse(
            success=result.returncode == 0,
            output=result.stdout,
            error=result.stderr,
            exit_code=result.returncode
        )
    except subprocess.TimeoutExpired:
        return SystemCommandResponse(
            success=False,
            output="",
            error="Komut zaman aşımına uğradı",
            exit_code=-1
        )
    except Exception as e:
        return SystemCommandResponse(
            success=False,
            output="",
            error=str(e),
            exit_code=-1
        )

@api_router.post("/system/file", response_model=FileOperationResponse)
async def file_operations(file_op: FileOperation):
    """Handle file system operations"""
    try:
        if file_op.operation == "read":
            with open(file_op.path, 'r', encoding='utf-8') as f:
                content = f.read()
            return FileOperationResponse(success=True, content=content)
        
        elif file_op.operation == "write":
            with open(file_op.path, 'w', encoding='utf-8') as f:
                f.write(file_op.content or "")
            return FileOperationResponse(success=True)
        
        elif file_op.operation == "create":
            Path(file_op.path).touch()
            if file_op.content:
                with open(file_op.path, 'w', encoding='utf-8') as f:
                    f.write(file_op.content)
            return FileOperationResponse(success=True)
        
        elif file_op.operation == "delete":
            os.remove(file_op.path)
            return FileOperationResponse(success=True)
        
        elif file_op.operation == "list":
            path = Path(file_op.path)
            if path.is_dir():
                files = [str(item) for item in path.iterdir()]
                return FileOperationResponse(success=True, files=files)
            else:
                return FileOperationResponse(success=False, error="Belirtilen yol bir klasör değil")
        
        else:
            return FileOperationResponse(success=False, error="Bilinmeyen işlem")
            
    except Exception as e:
        return FileOperationResponse(success=False, error=str(e))

# Conversation Management
@api_router.post("/conversations", response_model=ConversationSession)
async def create_conversation(title: str = "Yeni Konuşma"):
    """Create a new conversation session"""
    session = ConversationSession(title=title)
    session_dict = session.dict()
    await db.conversation_sessions.insert_one(session_dict)
    return session

@api_router.get("/conversations", response_model=List[ConversationSession])
async def get_conversations():
    """Get all conversation sessions"""
    sessions = await db.conversation_sessions.find().sort("updated_at", -1).to_list(100)
    return [ConversationSession(**session) for session in sessions]

@api_router.post("/conversations/{session_id}/messages", response_model=ConversationMessage)
async def add_message(session_id: str, role: str, content: str, metadata: Optional[Dict[str, Any]] = None):
    """Add a message to a conversation"""
    message = ConversationMessage(
        session_id=session_id,
        role=role,
        content=content,
        metadata=metadata or {}
    )
    
    message_dict = message.dict()
    # Convert datetime to ISO string for MongoDB
    message_dict['timestamp'] = message_dict['timestamp'].isoformat()
    await db.conversation_messages.insert_one(message_dict)
    
    # Update session
    await db.conversation_sessions.update_one(
        {"id": session_id},
        {
            "$set": {"updated_at": datetime.now(timezone.utc).isoformat()},
            "$inc": {"message_count": 1}
        }
    )
    
    return message

@api_router.get("/conversations/{session_id}/messages", response_model=List[ConversationMessage])
async def get_messages(session_id: str):
    """Get messages for a conversation"""
    messages = await db.conversation_messages.find({"session_id": session_id}).sort("timestamp", 1).to_list(1000)
    return [ConversationMessage(**msg) for msg in messages]

# Web Search Endpoint (basic implementation)
@api_router.post("/search")
async def web_search(query: str):
    """Basic web search functionality"""
    try:
        # This is a placeholder - you might want to integrate with a real search API
        result = subprocess.run(
            f"curl -s 'https://duckduckgo.com/html/?q={query}'",
            shell=True,
            capture_output=True,
            text=True,
            timeout=10
        )
        
        return {
            "success": True,
            "query": query,
            "results": "Arama sonuçları (geliştirilmesi gerekiyor)",
            "raw_html": result.stdout[:1000]  # First 1000 chars
        }
    except Exception as e:
        return {
            "success": False,
            "error": str(e)
        }

# Application Control
@api_router.post("/apps/launch")
async def launch_application(app_name: str):
    """Launch an application"""
    try:
        if os.name == 'nt':  # Windows
            subprocess.Popen(app_name, shell=True)
        else:  # Linux/Mac
            subprocess.Popen(app_name, shell=True)
        
        return {"success": True, "message": f"{app_name} başlatıldı"}
    except Exception as e:
        return {"success": False, "error": str(e)}

# Include the router in the main app
app.include_router(api_router)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','),
    allow_methods=["*"],
    allow_headers=["*"],
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

@app.on_event("shutdown")
async def shutdown_db_client():
    client.close()