import asyncio
import hmac
import io
import json
import logging
import math
import os
import threading
import warnings
from datetime import datetime, timezone

import modal

logger = logging.getLogger(__name__)

MAX_UPLOAD_BYTES = 4 * 1024 * 1024
MAX_REQUEST_BODY_BYTES = 5 * 1024 * 1024
PDF_RENDER_SCALE = 2
PDF_MAX_PAGES = 20
PDF_MAX_PAGE_DIMENSION = 4096
PDF_MAX_TOTAL_PIXELS = 40_000_000
IMAGE_MAX_DIMENSION = 4096
IMAGE_MAX_PIXELS = 16_000_000
UPLOAD_CHUNK_SIZE = 64 * 1024

_INVALID_DOCUMENT_DETAIL = "Unsupported or corrupt file."
_LIMIT_DOCUMENT_DETAIL = "File exceeds allowed processing limits."

# 1. Definisi Image
image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("libglib2.0-0", "libgl1", "libsm6", "libxext6")
    .pip_install(
        "python-doctr[torch]",
        "torch",
        "torchvision",
        "pypdfium2",
        "pillow",
        "fastapi[standard]",
        "python-multipart"
    )
    .run_commands(
        "USE_TORCH=1 python -c 'from doctr.models import ocr_predictor; ocr_predictor(pretrained=True)'"
    )
)

app = modal.App("doctr-web-api")

_predictor = None
_inference_lock = threading.Lock()


class _RejectedDocument(Exception):
    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _close_quietly(resource) -> None:
    if resource is None:
        return
    try:
        resource.close()
    except Exception:
        pass


def _get_header(scope, name: bytes) -> bytes | None:
    for header_name, value in scope.get("headers", []):
        if header_name.lower() == name:
            return value
    return None


def _extract_api_token(scope) -> str | None:
    authorization = _get_header(scope, b"authorization")
    if authorization is not None:
        scheme, _, credentials = authorization.decode("latin-1").strip().partition(" ")
        if scheme.lower() == "bearer":
            return credentials.strip()
    api_key = _get_header(scope, b"x-api-key")
    if api_key is not None:
        return api_key.decode("latin-1").strip()
    return None


def _authorize_request(scope) -> tuple[int, str] | None:
    expected_key = os.environ.get("OCR_API_KEY")
    if not expected_key:
        return 500, "OCR_API_KEY environment variable is not configured on the server."
    token = _extract_api_token(scope)
    if token is None or not hmac.compare_digest(token.encode("utf-8"), expected_key.encode("utf-8")):
        return 401, "Could not validate credentials. Missing or invalid API key."
    return None


async def _send_json(send, status_code: int, payload: dict) -> None:
    body = json.dumps(payload).encode("utf-8")
    await send({
        "type": "http.response.start",
        "status": status_code,
        "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode("ascii")),
        ],
    })
    await send({"type": "http.response.body", "body": body})


class RequestGuardMiddleware:
    """Authenticate before body handling and cap request bodies before FastAPI parsing."""

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") == "OPTIONS":
            await self.app(scope, receive, send)
            return

        rejection = _authorize_request(scope)
        if rejection is not None:
            status_code, detail = rejection
            await _send_json(send, status_code, {"detail": detail})
            return

        if scope.get("method") in ("POST", "PUT", "PATCH"):
            content_length = _get_header(scope, b"content-length")
            if content_length is not None:
                try:
                    declared_length = int(content_length.strip())
                except ValueError:
                    await _send_json(send, 400, {"detail": "Invalid Content-Length header."})
                    return
                if declared_length < 0:
                    await _send_json(send, 400, {"detail": "Invalid Content-Length header."})
                    return
                if declared_length > MAX_REQUEST_BODY_BYTES:
                    await _send_json(send, 413, {"detail": "Request body too large."})
                    return

            buffered = bytearray()
            while True:
                message = await receive()
                if message["type"] == "http.disconnect":
                    return
                if message["type"] != "http.request":
                    continue
                chunk = message.get("body") or b""
                if len(buffered) + len(chunk) > MAX_REQUEST_BODY_BYTES:
                    await _send_json(send, 413, {"detail": "Request body too large."})
                    return
                buffered.extend(chunk)
                if not message.get("more_body", False):
                    break

            body = bytes(buffered)
            delivered = False

            async def replay_receive():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {"type": "http.request", "body": body, "more_body": False}
                return await receive()

            await self.app(scope, replay_receive, send)
        else:
            await self.app(scope, receive, send)


def _detect_document_format(content: bytes) -> str | None:
    if content.startswith(b"%PDF-"):
        return "pdf"
    if content.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "webp"
    return None


def _preflight_pdf(content: bytes):
    import numpy as np
    import pypdfium2 as pdfium

    document = None
    try:
        try:
            document = pdfium.PdfDocument(content)
            page_count = len(document)
        except Exception:
            raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL) from None

        if page_count < 1:
            raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
        if page_count > PDF_MAX_PAGES:
            raise _RejectedDocument(413, _LIMIT_DOCUMENT_DETAIL)

        render_sizes = []
        total_pixels = 0
        for index in range(page_count):
            page = None
            try:
                page = document[index]
                width, height = page.get_size()
            except Exception:
                raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL) from None
            finally:
                _close_quietly(page)

            if (
                isinstance(width, bool) or isinstance(height, bool)
                or not isinstance(width, (int, float)) or not isinstance(height, (int, float))
                or not math.isfinite(width) or not math.isfinite(height)
                or width <= 0 or height <= 0
            ):
                raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)

            pixel_width = math.ceil(width * PDF_RENDER_SCALE)
            pixel_height = math.ceil(height * PDF_RENDER_SCALE)
            if pixel_width <= 0 or pixel_height <= 0:
                raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
            if pixel_width > PDF_MAX_PAGE_DIMENSION or pixel_height > PDF_MAX_PAGE_DIMENSION:
                raise _RejectedDocument(413, _LIMIT_DOCUMENT_DETAIL)
            total_pixels += pixel_width * pixel_height
            if total_pixels > PDF_MAX_TOTAL_PIXELS:
                raise _RejectedDocument(413, _LIMIT_DOCUMENT_DETAIL)
            render_sizes.append((pixel_width, pixel_height))

        pages = []
        for index, (expected_width, expected_height) in enumerate(render_sizes):
            page = None
            bitmap = None
            try:
                try:
                    page = document[index]
                    bitmap = page.render(scale=PDF_RENDER_SCALE, rev_byteorder=True)
                except Exception:
                    raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL) from None
                if bitmap.width != expected_width or bitmap.height != expected_height:
                    raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
                pages.append(np.array(bitmap.to_numpy(), dtype=np.uint8, copy=True))
            finally:
                _close_quietly(bitmap)
                _close_quietly(page)
        return pages
    finally:
        _close_quietly(document)


def _preflight_image(content: bytes, expected_format: str):
    import numpy as np
    from PIL import Image

    pixels = None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(content)) as image:
                if image.format != expected_format:
                    raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
                if getattr(image, "is_animated", False) or getattr(image, "n_frames", 1) != 1:
                    raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
                width, height = image.size
                if (
                    isinstance(width, bool) or isinstance(height, bool)
                    or not isinstance(width, int) or not isinstance(height, int)
                    or width <= 0 or height <= 0
                ):
                    raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
                if (
                    width > IMAGE_MAX_DIMENSION
                    or height > IMAGE_MAX_DIMENSION
                    or width * height > IMAGE_MAX_PIXELS
                ):
                    raise _RejectedDocument(413, _LIMIT_DOCUMENT_DETAIL)
                image.load()
                rgb_image = image.convert("RGB")
                try:
                    pixels = np.array(rgb_image, dtype=np.uint8, copy=True)
                finally:
                    rgb_image.close()
    except _RejectedDocument:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise _RejectedDocument(413, _LIMIT_DOCUMENT_DETAIL) from None
    except Exception:
        raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL) from None

    if pixels is None or pixels.ndim != 3 or pixels.shape[2] != 3:
        raise _RejectedDocument(400, _INVALID_DOCUMENT_DETAIL)
    return pixels


def _get_predictor():
    global _predictor
    if _predictor is None:
        os.environ["USE_TORCH"] = "1"
        from doctr.models import ocr_predictor
        _predictor = ocr_predictor(pretrained=True).cuda()
    return _predictor


def _run_inference(pages):
    with _inference_lock:
        predictor = _get_predictor()
        return predictor(pages)


def transform_result(result, filename: str):
    """Transform docTR result to standardized format."""
    exported = result.export()
    pages = []

    for page_idx, page in enumerate(exported["pages"]):
        full_text_parts = []
        blocks = []

        for block in page["blocks"]:
            block_text_parts = []
            block_confidences = []

            for line in block["lines"]:
                for word in line["words"]:
                    block_text_parts.append(word["value"])
                    block_confidences.append(word["confidence"])

            block_text = " ".join(block_text_parts)
            full_text_parts.append(block_text)

            blocks.append({
                "geometry": block["geometry"],
                "text": block_text,
                "confidence": sum(block_confidences) / len(block_confidences) if block_confidences else 0
            })

        pages.append({
            "page_index": page_idx,
            "dimensions": page["dimensions"],
            "full_text": "\n".join(full_text_parts),
            "blocks": blocks
        })

    return {
        "status": "success",
        "message": "OCR processed successfully",
        "data": {
            "filename": filename,
            "page_count": len(pages),
            "pages": pages
        },
        "metadata": {
            "model": "doctr",
            "backend": "torch",
            "timestamp": datetime.now(timezone.utc).replace(tzinfo=None).isoformat()
        }
    }


async def _read_upload_limited(upload, limit: int) -> bytes:
    from fastapi import HTTPException

    chunks = []
    total = 0
    while total <= limit:
        chunk = await upload.read(min(UPLOAD_CHUNK_SIZE, limit + 1 - total))
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
    if total > limit:
        raise HTTPException(status_code=413, detail="File is too large.")
    return b"".join(chunks)


@app.function(
    image=image,
    gpu="T4",
    timeout=600,
    scaledown_window=60,
    max_containers=1,
    memory=4096, # Tambah memori ke 4GB
    secrets=[modal.Secret.from_dotenv()]
)
@modal.asgi_app(label="ocr-api", requires_proxy_auth=True)
def api():
    from fastapi import FastAPI, File, UploadFile, HTTPException
    from fastapi.middleware.cors import CORSMiddleware

    web_app = FastAPI(title="docTR OCR API")

    web_app.add_middleware(RequestGuardMiddleware)
    # Added last so CORS remains outermost, including on guard rejections.
    web_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @web_app.post("/")
    async def ocr_endpoint(file: UploadFile = File(...)):
        try:
            content = await _read_upload_limited(file, MAX_UPLOAD_BYTES)
            if not content:
                raise HTTPException(status_code=400, detail="File is empty.")

            document_format = _detect_document_format(content)
            if document_format is None:
                raise HTTPException(status_code=400, detail=_INVALID_DOCUMENT_DETAIL)

            try:
                if document_format == "pdf":
                    pages = _preflight_pdf(content)
                else:
                    pages = [_preflight_image(content, document_format.upper())]
            except _RejectedDocument as rejected:
                raise HTTPException(status_code=rejected.status_code, detail=rejected.detail) from None

            result = await asyncio.to_thread(_run_inference, pages)
            return transform_result(result, file.filename or "document")
        except HTTPException:
            raise
        except Exception as exc:
            logger.error("OCR processing failed: %s", type(exc).__name__)
            raise HTTPException(status_code=500, detail="Unable to process document.") from None

    return web_app


@app.local_entrypoint()
def test_local():
    # Gunakan modal run deploy_modal.py untuk mengetes secara lokal (remote execution)
    pdf_path = "sample_docs.pdf"
    with open(pdf_path, "rb") as f:
        pdf_bytes = f.read()

    # Catatan: test_local memanggil fungsi internal, bukan lewat HTTP
    # Tapi karena kita pakai asgi_app, kita sebaiknya mengetes lewat HTTP
    print(f"Deployment selesai. Gunakan test_endpoint.py untuk mencoba.")
