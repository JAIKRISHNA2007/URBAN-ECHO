"""Offline checks for the exact administrator notebook cell. No live credentials."""
import io
import json
import ssl
import unittest
import uuid
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


NOTEBOOK = Path(__file__).resolve().parents[2] / "scripts/verify-somangalam-admin.ipynb"
LOGIN = "/auth/v1/token?grant_type=password"
LOGOUT = "/auth/v1/logout?scope=local"
DIRECT = "/rest/v1/memberships?select=user_id&limit=1"
STEPS = [
    "Password sign-in",
    "me returned the Somangalam administrator",
    "admin_staff_list returned only the bootstrap membership",
    "my_reports returned an authorized Stage 4 page",
    "admin_issues returned an authorized Stage 4 page",
    "direct application table read was denied",
    "logout cleared the in-memory session",
]


class NotebookTest(unittest.TestCase):
    def setUp(self):
        notebook = json.loads(NOTEBOOK.read_text(encoding="utf-8"))
        self.assertEqual([cell["cell_type"] for cell in notebook["cells"]], ["markdown", "code"])
        code = notebook["cells"][1]
        self.assertEqual(code["outputs"], [])
        self.assertIsNone(code["execution_count"])
        self.source = compile("".join(code["source"]), str(NOTEBOOK), "exec")
        self.user_id = str(uuid.uuid4())
        self.inputs = ["sb_publishable_fixture", "admin@example.invalid", "fictional input"]
        self.calls = []
        self.ids = set()
        self.replies = {
            LOGIN: (200, {"access_token": "fixture-access", "refresh_token": "fixture-refresh",
                          "user": {"id": self.user_id}}),
            "me": (200, {"user_id": self.user_id, "display_name": "Admin", "language": "en",
                         "village_name": "Somangalam", "village_id": str(uuid.uuid4()), "role": "admin"}),
            "admin_staff_list": (200, {"items": [{"user_id": self.user_id, "display_name": "Admin",
                                                  "active": True, "role": "admin"}], "teams": []}),
            "my_reports": (200, {"items": [], "next_cursor": None}),
            "admin_issues": (200, {"items": [{"private": "fixture"}], "next_cursor": "opaque"}),
            DIRECT: (403, {"code": "42501", "message": "private error"}),
            LOGOUT: (204, None),
        }

    def respond(self, method, path, body, headers):
        self.assertEqual(method, "GET" if path == DIRECT else "POST")
        self.assertEqual(headers["apikey"], self.inputs[0])
        if path == LOGIN:
            self.assertNotIn("Authorization", headers)
            self.assertEqual(json.loads(body), {"email": self.inputs[1], "password": self.inputs[2]})
        else:
            self.assertEqual(headers["Authorization"], "Bearer fixture-access")
        if path == "/functions/v1/api":
            request = json.loads(body)
            name = request["action"]
            self.assertIn(name, ("me", "admin_staff_list", "my_reports", "admin_issues"))
            self.assertEqual(request["api_version"], 1)
            self.assertEqual(request["payload"], {} if name in ("me", "admin_staff_list") else {"limit": 1})
            request_id = request["request_id"]
            self.assertEqual(uuid.UUID(request_id).version, 4)
            self.assertNotIn(request_id, self.ids)
            self.ids.add(request_id)
            self.calls.append(name)
            status, data = self.replies[name]
            return status, {"request_id": request_id, "ok": True, "data": data}
        self.calls.append(path)
        return self.replies[path]

    def execute(self, masking=True, wrong_id=False, interrupt=False):
        output = io.StringIO()
        kernel = SimpleNamespace()
        if masking:
            kernel.getpass = Mock(side_effect=self.inputs)
        scope = {"get_ipython": lambda: SimpleNamespace(kernel=kernel)}

        def reply():
            args, kwargs = connection.request.call_args
            status, data = self.respond(*args, **kwargs)
            if wrong_id and self.calls[-1] == "me":
                data["request_id"] = str(uuid.uuid4())
            if interrupt and self.calls[-1] == "admin_issues":
                raise KeyboardInterrupt("fixture-access")
            response = connection.getresponse.return_value.__enter__.return_value
            response.status = status
            response.read.return_value = json.dumps(data).encode() if status != 204 else b""
            return connection.getresponse.return_value

        with patch("http.client.HTTPSConnection") as https, patch("socket.create_connection") as network, \
                patch("builtins.input") as plain_input, redirect_stdout(output), redirect_stderr(output):
            connection = https.return_value
            connection.getresponse.side_effect = reply
            exec(self.source, scope)
            network.assert_not_called()
            plain_input.assert_not_called()
            self.assertEqual(connection.close.call_count, https.call_count)
            for call in https.call_args_list:
                self.assertEqual(call.args, ("ryhkgewtloifyohswxhk.supabase.co",))
                self.assertTrue(call.kwargs["context"].check_hostname)
                self.assertEqual(call.kwargs["context"].verify_mode, ssl.CERT_REQUIRED)
                self.assertLessEqual(call.kwargs["timeout"], 15)
        self.assertEqual(set(scope), {"__builtins__", "get_ipython", "verify_somangalam"})
        return output.getvalue().splitlines()

    def test_all_seven_and_only_expected_requests(self):
        self.assertEqual(self.execute(), ["PASS " + label for label in STEPS])
        self.assertEqual(self.calls, list(self.replies))

    def test_no_fallback_for_missing_masking_or_wrong_key_type(self):
        self.assertEqual(self.execute(masking=False), ["FAIL Private masked input"])
        self.inputs[0] = "wrong-kind"
        self.assertEqual(self.execute(), ["FAIL Private masked input"])
        self.assertEqual(self.calls, [])

    def test_sign_in_error_or_redirect_is_never_retried(self):
        for status in (302, 400, 401, 429, 503):
            with self.subTest(status=status):
                self.calls.clear()
                self.replies[LOGIN] = (status, {"message": self.inputs[2]})
                self.assertEqual(self.execute(), ["FAIL " + STEPS[0]])
                self.assertEqual(self.calls, [LOGIN])

    def test_invalid_identity_or_directory_stops_reads_and_logs_out(self):
        for name, replacement, index in [
            (LOGIN, {"user": {}}, 0),
            ("me", {"role": "staff"}, 1),
            ("me", {"user_id": str(uuid.uuid4())}, 1),
            ("me", {"village_name": "Other village"}, 1),
            ("admin_staff_list", {"teams": [{}]}, 2),
            ("admin_staff_list", {"items": [{}, {}]}, 2),
            ("my_reports", {"items": [{}, {}]}, 3),
            ("admin_issues", {"next_cursor": False}, 4),
        ]:
            with self.subTest(name=name, fields=list(replacement)):
                self.calls.clear()
                with patch.dict(self.replies[name][1], replacement):
                    result = self.execute()
                self.assertEqual(result, ["PASS " + s for s in STEPS[:index]]
                                 + ["FAIL " + STEPS[index], "PASS " + STEPS[6]])
                self.assertEqual(self.calls, list(self.replies)[:index + 1] + [LOGOUT])

    def test_response_mismatch_and_interruption_do_not_skip_logout(self):
        self.assertEqual(self.execute(wrong_id=True)[-2:], ["FAIL " + STEPS[1], "PASS " + STEPS[6]])
        self.assertEqual(self.execute(interrupt=True)[-2:], ["FAIL " + STEPS[4], "PASS " + STEPS[6]])

    def test_table_denial_requires_permission_error_and_no_data(self):
        for reply in [(200, []), (401, {}), (403, {"code": "other"}),
                      (403, {"code": "42501", "data": [{"user_id": self.user_id}]})]:
            with self.subTest(status=reply[0]):
                self.replies[DIRECT] = reply
                self.assertEqual(self.execute()[-2:], ["FAIL " + STEPS[5], "PASS " + STEPS[6]])

    def test_failed_logout_is_a_separate_failure(self):
        self.replies[LOGOUT] = (401, {"message": "fixture-access"})
        self.assertEqual(self.execute(), ["PASS " + s for s in STEPS[:6]] + ["FAIL " + STEPS[6]])
        self.assertEqual(self.calls.count(LOGOUT), 1)


if __name__ == "__main__":
    unittest.main()
