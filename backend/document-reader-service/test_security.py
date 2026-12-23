import asyncio
import io
import os
import struct
import threading
import time
import unittest
import zlib
from concurrent.futures import ThreadPoolExecutor
from unittest import mock

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

import main

TEST_API_KEY = "test-api-key"
_DEFAULT = object()


def make_pdf(page_sizes):
    objects = []
    count = len(page_sizes)
    kids = " ".join(f"{3 + 2 * index} 0 R" for index in range(count))
    objects.append((1, b"<< /Type /Catalog /Pages 2 0 R >>"))
    objects.append((2, f"<< /Type /Pages /Kids [{kids}] /Count {count} >>".encode()))
    for index, (width, height) in enumerate(page_sizes):
        page_id = 3 + 2 * index
        content_id = page_id + 1
        objects.append((
            page_id,
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] "
            f"/Contents {content_id} 0 R /Resources << >> >>".encode(),
        ))
        objects.append((content_id, b"<< /Length 0 >>\nstream\n\nendstream"))

    output = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = {}
    for object_id, body in objects:
        offsets[object_id] = len(output)
        output += f"{object_id} 0 obj\n".encode() + body + b"\nendobj\n"

    max_id = max(object_id for object_id, _ in objects)
    xref_offset = len(output)
    output += f"xref\n0 {max_id + 1}\n".encode()
    output += b"0000000000 65535 f \n"
    for object_id in range(1, max_id + 1):
        output += f"{offsets[object_id]:010d} 00000 n \n".encode()
    output += f"trailer\n<< /Size {max_id + 1} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n".encode()
    return bytes(output)


def make_image(image_format, width=64, height=48):
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buffer, format=image_format)
    return buffer.getvalue()


def make_png_header(width, height):
    signature = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    chunk = struct.pack(">I", len(ihdr)) + b"IHDR" + ihdr + struct.pack(
        ">I", zlib.crc32(b"IHDR" + ihdr) & 0xFFFFFFFF
    )
    return signature + chunk + b"\x00\x00\x00\x00IEND\xaeB`\x82"


class FakeResult:
    def export(self):
        return {"pages": []}


class FakePredictor:
    def __init__(self):
        self.calls = []

    def __call__(self, pages):
        self.calls.append(pages)
        return FakeResult()


class FailingPredictor:
    def __call__(self, pages):
        raise RuntimeError("secret document content must not leak")


class SlowPredictor:
    def __init__(self):
        self.lock = threading.Lock()
        self.active = 0
        self.max_active = 0
        self.calls = 0

    def __call__(self, pages):
        with self.lock:
            self.active += 1
            self.calls += 1
            self.max_active = max(self.max_active, self.active)
        time.sleep(0.25)
        with self.lock:
            self.active -= 1
        return FakeResult()


class DocumentReaderSecurityTests(unittest.TestCase):
    def setUp(self):
        self.env_patch = mock.patch.dict(os.environ, {"OCR_API_KEY": TEST_API_KEY})
        self.env_patch.start()
        self.addCleanup(self.env_patch.stop)

        main._predictor = None
        self.fake = FakePredictor()
        self.get_predictor_patch = mock.patch.object(main, "_get_predictor", return_value=self.fake)
        self.get_predictor = self.get_predictor_patch.start()
        self.addCleanup(self.get_predictor_patch.stop)

        self.app = main.api.get_raw_f()()
        self.client = TestClient(self.app)
        self.addCleanup(self.client.close)

    def post_file(self, data, filename="receipt.pdf", content_type="application/pdf", headers=_DEFAULT):
        if headers is _DEFAULT:
            headers = {"X-API-Key": TEST_API_KEY}
        return self.client.post(
            "/",
            headers=headers,
            files={"file": (filename, data, content_type)},
        )

    def assert_rejected_without_inference(self, response, status_code):
        self.assertEqual(response.status_code, status_code)
        self.get_predictor.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    def test_small_valid_pdf_accepted_and_preflighted(self):
        response = self.post_file(make_pdf([(612, 792)]), filename="receipt.pdf")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["status"], "success")
        self.assertEqual(len(self.fake.calls), 1)
        pages = self.fake.calls[0]
        self.assertEqual(len(pages), 1)
        self.assertEqual(pages[0].shape, (1584, 1224, 3))
        self.assertEqual(pages[0].dtype, np.uint8)

    def test_small_valid_images_accepted(self):
        cases = [
            ("PNG", "receipt.png", "image/png"),
            ("JPEG", "receipt.jpg", "image/jpeg"),
            ("WEBP", "receipt.webp", "image/webp"),
        ]
        for image_format, filename, content_type in cases:
            with self.subTest(image_format=image_format):
                self.fake.calls.clear()
                response = self.post_file(
                    make_image(image_format), filename=filename, content_type=content_type
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(len(self.fake.calls), 1)
                page = self.fake.calls[0][0]
                self.assertEqual(page.shape, (48, 64, 3))
                self.assertEqual(page.dtype, np.uint8)

    def test_pdf_with_too_many_pages_rejected(self):
        response = self.post_file(make_pdf([(612, 792)] * 21), filename="many.pdf")
        self.assert_rejected_without_inference(response, 413)

    def test_pdf_with_giant_page_rejected(self):
        response = self.post_file(make_pdf([(5000, 792)]), filename="giant.pdf")
        self.assert_rejected_without_inference(response, 413)

    def test_pdf_aggregate_pixels_rejected(self):
        # Each page renders at 4096x4096 (16.7M), three pages exceed the 40M aggregate cap.
        response = self.post_file(make_pdf([(2048, 2048)] * 3), filename="aggregate.pdf")
        self.assert_rejected_without_inference(response, 413)

    def test_corrupt_pdf_rejected(self):
        response = self.post_file(b"%PDF-1.4\nthis is not a valid pdf", filename="broken.pdf")
        self.assert_rejected_without_inference(response, 400)

    def test_giant_image_header_rejected_without_decode(self):
        headers = [
            make_png_header(5000, 5000),
            make_png_header(4097, 10),
            make_png_header(4096, 4096),
            make_png_header(10000, 10000),
        ]
        for header in headers:
            with self.subTest(width_height=header[16:24].hex()):
                response = self.post_file(header, filename="giant.png", content_type="image/png")
                self.assert_rejected_without_inference(response, 413)

    def test_multiframe_image_rejected(self):
        frames = [
            Image.new("RGB", (16, 16), "red"),
            Image.new("RGB", (16, 16), "blue"),
        ]
        buffer = io.BytesIO()
        frames[0].save(
            buffer, format="WEBP", save_all=True, append_images=frames[1:], duration=50, loop=0
        )
        response = self.post_file(buffer.getvalue(), filename="animated.webp", content_type="image/webp")
        self.assert_rejected_without_inference(response, 400)

    def test_unsupported_or_malformed_image_rejected(self):
        gif_buffer = io.BytesIO()
        Image.new("RGB", (8, 8), "white").save(gif_buffer, format="GIF")
        malformed_png = b"\x89PNG\r\n\x1a\n" + b"not a real png"
        for data, content_type in [
            (gif_buffer.getvalue(), "image/gif"),
            (malformed_png, "image/png"),
            (b"plain text receipt", "text/plain"),
            (b"", "application/pdf"),
        ]:
            with self.subTest(content_type=content_type, size=len(data)):
                response = self.post_file(data, content_type=content_type)
                self.assert_rejected_without_inference(response, 400)

    def test_upload_over_four_mib_rejected(self):
        oversized = b"%PDF-" + b"0" * (main.MAX_UPLOAD_BYTES + 1 - 5)
        self.assertEqual(len(oversized), main.MAX_UPLOAD_BYTES + 1)
        response = self.post_file(oversized, filename="huge.pdf")
        self.assert_rejected_without_inference(response, 413)

    def test_multipart_over_five_mib_rejected_before_parsing(self):
        oversized = b"%PDF-" + b"0" * (main.MAX_REQUEST_BODY_BYTES + 1)
        response = self.post_file(oversized, filename="huge.pdf")
        self.assertEqual(response.status_code, 413)
        self.assertIn("Request body too large", response.json()["detail"])
        self.assert_rejected_without_inference(response, 413)

    def test_body_limit_without_content_length(self):
        sent = []

        async def run_request():
            chunks = [b"a" * (1024 * 1024) for _ in range(5)] + [b"b" * 1024]
            messages = [
                {"type": "http.request", "body": chunk, "more_body": True} for chunk in chunks
            ]

            async def receive():
                if messages:
                    return messages.pop(0)
                return {"type": "http.disconnect"}

            async def send(message):
                sent.append(message)

            scope = {
                "type": "http",
                "asgi": {"version": "3.0"},
                "http_version": "1.1",
                "method": "POST",
                "scheme": "http",
                "path": "/",
                "raw_path": b"/",
                "query_string": b"",
                "root_path": "",
                "headers": [
                    (b"x-api-key", TEST_API_KEY.encode()),
                    (b"content-type", b"multipart/form-data; boundary=test"),
                ],
                "client": ("testclient", 1234),
                "server": ("testserver", 80),
            }
            await self.app(scope, receive, send)

        asyncio.run(run_request())
        start = next(message for message in sent if message["type"] == "http.response.start")
        self.assertEqual(start["status"], 413)
        self.get_predictor.assert_not_called()
        self.assertEqual(self.fake.calls, [])

    def test_unauthorized_rejected_before_processing(self):
        pdf = make_pdf([(612, 792)])
        for headers in [{}, {"X-API-Key": "wrong-key"}, {"Authorization": "Bearer wrong-key"}]:
            with self.subTest(headers=headers):
                response = self.post_file(pdf, headers=headers)
                self.assert_rejected_without_inference(response, 401)

    def test_unconfigured_api_key_fails_closed(self):
        pdf = make_pdf([(612, 792)])
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("OCR_API_KEY", None)
            response = self.post_file(pdf, headers={})
        self.assert_rejected_without_inference(response, 500)
        self.assertIn("OCR_API_KEY environment variable is not configured", response.json()["detail"])

    def test_authentication_checked_before_body_limit(self):
        oversized = b"%PDF-" + b"0" * (main.MAX_REQUEST_BODY_BYTES + 1)
        response = self.post_file(oversized, headers={})
        self.assert_rejected_without_inference(response, 401)

    def test_unexpected_failure_returns_generic_500_without_content(self):
        with mock.patch.object(main, "_get_predictor", return_value=FailingPredictor()):
            with self.assertLogs(main.logger, level="ERROR") as captured:
                response = self.post_file(make_pdf([(612, 792)]))
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response.json()["detail"], "Unable to process document.")
        self.assertNotIn("secret document content", response.text)
        self.assertNotIn("secret document content", "\n".join(captured.output))

    def test_inference_concurrency_is_one(self):
        slow = SlowPredictor()
        pdf = make_pdf([(612, 792)])
        barrier = threading.Barrier(2)

        def send_request():
            client = TestClient(self.app)
            try:
                barrier.wait(timeout=5)
                return client.post(
                    "/",
                    headers={"X-API-Key": TEST_API_KEY},
                    files={"file": ("receipt.pdf", pdf, "application/pdf")},
                ).status_code
            finally:
                client.close()

        with mock.patch.object(main, "_get_predictor", return_value=slow):
            with ThreadPoolExecutor(max_workers=2) as executor:
                statuses = list(executor.map(lambda _: send_request(), range(2)))

        self.assertEqual(statuses, [200, 200])
        self.assertEqual(slow.calls, 2)
        self.assertEqual(slow.max_active, 1)


if __name__ == "__main__":
    unittest.main()
