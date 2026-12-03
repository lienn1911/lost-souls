
"""Microsoft sign-in checks. No real account or network is used."""
import asyncio
import json
import os
import secrets
import time
import unittest
from urllib.parse import parse_qs, urlsplit
from unittest.mock import AsyncMock, patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from test_server import server


class MicrosoftLoginFlow(unittest.TestCase):
    def setUp(self):
        self.browser = TestClient(server.app)
        self.env = patch.dict(os.environ, {
            "MICROSOFT_CLIENT_ID": "test-app",
            "MICROSOFT_CLIENT_SECRET": "test-only-secret",
            "MICROSOFT_REDIRECT_URI": "https://threadline.test/api/auth/microsoft/callback",
        })
        self.env.start()
        self.addCleanup(self.env.stop)

    def begin(self, mode="login"):
        start = self.browser.get(f"/api/auth/microsoft/start?mode={mode}", follow_redirects=False)
        self.assertEqual(start.status_code, 303)
        uri = urlsplit(start.headers["location"])
        self.assertEqual(uri.hostname, "login.microsoftonline.com")
        query = parse_qs(uri.query)
        self.assertEqual(query["code_challenge_method"], ["S256"])
        self.assertEqual(query["scope"], ["openid profile"])
        self.assertIn("HttpOnly", start.headers["set-cookie"])
        return query["state"][0]

    def finish(self, state, subject):
        upstream = AsyncMock()
        upstream.__aenter__.return_value.post.return_value.json = lambda: {"id_token": "mock-token"}
        upstream.__aenter__.return_value.post.return_value.raise_for_status = lambda: None
        with patch.object(server.httpx, "AsyncClient", return_value=upstream), patch.object(server, "verify_microsoft_identity", new=AsyncMock(return_value=subject)):
            return self.browser.get(f"/api/auth/microsoft/callback?state={state}&code=example", follow_redirects=False)

    def test_existing_account_links_and_signs_in_without_email_matching(self):
        subject = "tenant:stable-test-subject"
        email = f"microsoft-{secrets.token_hex(6)}@example.net"
        self.assertIn("microsoft_link_required", self.finish(self.begin(), subject).headers["location"])
        self.assertEqual(self.browser.get("/api/auth/me").status_code, 401)
        credentials = {"name": "Microsoft Tester", "email": email, "password": "sample-strong-password"}
        account = self.browser.post("/api/auth/register", json=credentials).json()
        state = self.begin("link")
        self.assertIn("microsoft_linked=1", self.finish(state, subject).headers["location"])
        self.assertTrue(self.browser.get("/api/auth/me").json()["microsoft_connected"])
        self.assertEqual(self.browser.get(f"/api/auth/microsoft/callback?state={state}&code=replay", follow_redirects=False).status_code, 400)
        self.browser.post("/api/auth/logout").raise_for_status()
        self.assertEqual(self.finish(self.begin(), subject).status_code, 303)
        self.assertEqual(self.browser.get("/api/auth/me").json()["id"], account["id"])

    def test_issuer_is_bound_to_token_tenant_and_signing_key(self):
        tenant = "11111111-2222-4333-8444-555555555555"
        issuer = f"https://login.microsoftonline.com/{tenant}/v2.0"
        secret = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        key = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(secret.public_key()))
        key.update(kid="k1", issuer=server.MICROSOFT_ISSUER_TEMPLATE)
        stamp = int(time.time())
        claims = {"iss": issuer, "tid": tenant, "aud": "test-app", "sub": "microsoft-user", "nonce": "nonce", "exp": stamp + 300, "iat": stamp}
        token = jwt.encode(claims, secret, algorithm="RS256", headers={"kid": "k1"})
        client = AsyncMock()
        result = client.get.return_value
        result.json = lambda: {"keys": [key]}
        result.raise_for_status = lambda: None
        self.assertEqual(asyncio.run(server.verify_microsoft_identity(token, "test-app", "nonce", client)), tenant + ":microsoft-user")
        with self.assertRaises((ValueError, jwt.PyJWTError)):
            asyncio.run(server.verify_microsoft_identity(token, "another-app", "nonce", client))
        key["issuer"] = "https://login.microsoftonline.com/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/v2.0"
        with self.assertRaises(ValueError):
            asyncio.run(server.verify_microsoft_identity(token, "test-app", "nonce", client))
