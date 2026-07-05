from fastapi import APIRouter

router = APIRouter(prefix="/users")

@router.get("/{user_id}")
async def get_user(user_id: int):
    return {"id": user_id}

@router.delete("/{user_id}/sessions")
async def clear_sessions(user_id: int):
    return {"cleared": True}
