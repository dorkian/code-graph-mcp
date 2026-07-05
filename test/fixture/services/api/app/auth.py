from fastapi import APIRouter

router = APIRouter(prefix="/auth")

@router.post("/login")
async def login(payload: dict):
    return {"token": "abc"}

@router.post("/logout")
async def logout():
    return {"ok": True}
