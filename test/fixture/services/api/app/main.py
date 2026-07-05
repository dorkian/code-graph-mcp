from fastapi import FastAPI
from .auth import router as auth_router
from .users import router as users_router

app = FastAPI()
app.include_router(auth_router, prefix="/api")
app.include_router(users_router, prefix="/api")

@app.get("/api/stats")
async def get_stats():
    return {"revenue": 42}
