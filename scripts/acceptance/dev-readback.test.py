import copy
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("probe", Path(__file__).with_name("dev-readback.py"))
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


class Readback(unittest.TestCase):
    def setUp(self):
        run = "1704067200000-" + "1"*32
        bundle = "com.linchen.code-agent.dev6"
        self.receipt = dict(run=run, bundle=bundle, serverStart="2024-01-01T00:00:00Z", started=1704067200000, eventId="2"*32)
        props = dict(neo_acceptance=run, neo_bundle=bundle, environment="dev")
        self.event = dict(projectID="12", type="error", dateReceived="2024-01-01T00:00:02Z", eventID="2"*32, dateCreated="2024-01-01T00:00:01Z",
                          tags=[dict(key=k, value=v) for k, v in props.items()])
        props.update({"neo_trigger_ms": self.receipt["started"], "$sent_at":"2024-01-01T00:00:01Z",
                      "$geoip_disable": True, "$process_person_profile": False})
        self.row = ["neo_dev_acceptance", "neo-dev-"+run, "2024-01-01T00:00:02Z", props, "3"*32]

    def test_bound_readback(self):
        result = probe.verify(self.receipt, "12", self.event, [self.row])
        self.assertEqual(result["status"], "ready_for_review")
        self.assertNotIn("properties", result)

    def test_reject_mismatch_and_private_fields(self):
        for rows in ([], [self.row, self.row]):
            with self.assertRaises(probe.Unverified):
                probe.verify(self.receipt, "12", self.event, rows)
        for field, value in (("projectID", "13"), ("dateCreated", "2023-12-31T23:59:59Z"),
                             ("user", {"email": "x@example.com"}), ("tags", []), ("eventID", "4"*32)):
            with self.assertRaises(probe.Unverified):
                probe.verify(self.receipt, "12", dict(self.event, **{field: value}), [self.row])
        for key, value in (("neo_trigger_ms", 0), ("$geoip_disable", False), ("environment", "production"), ("label", "/Users/example/docs"),
                           ("neo_acceptance", "another"), ("$ip", "127.0.0.1")):
            row = copy.deepcopy(self.row)
            row[3][key] = value
            with self.assertRaises(probe.Unverified):
                probe.verify(self.receipt, "12", self.event, [row])

    def test_missing_credentials(self):
        with patch.object(probe, "cli", return_value=self.event), \
                patch.object(probe.subprocess, "run") as run, self.assertRaises(probe.Unverified):
            run.return_value.returncode = 1
            probe.readback(self.receipt, "org", "12", "34")
        self.assertEqual(run.call_args.kwargs["env"]["HOG_PROJECT_ID"], "34")

    def test_hostname_in_backend_tags(self):
        tags = self.event["tags"] + [{"key": "server_name", "value": "private-device.local"}]
        with self.assertRaises(probe.Unverified):
            probe.verify(self.receipt, "12", dict(self.event, tags=tags), [self.row])

    def test_synthetic_user_tag(self):
        def verify(value, user):
            tags = self.event["tags"] + [{"key": "user", "value": value}]
            return probe.verify(self.receipt, "12", dict(self.event, tags=tags, user=user), [self.row])
        masked = {"ip_address": "0.0.0.0"}
        self.assertEqual(verify("ip:0.0.0.0", masked)["status"], "ready_for_review")
        for tag, user in (("ip:192.0.2.1", masked), ("id:123", masked), ("ip:0.0.0.0", {}),
                          ("ip:0.0.0.0", dict(masked, id="123")), ("ip:0.0.0.0", dict(masked, name="person"))):
            with self.assertRaises(probe.Unverified):
                verify(tag, user)

    def test_nested(self):
        with self.assertRaises(probe.Unverified):
            probe.verify(self.receipt, "12", self.event, [self.row[:3]+[dict(self.row[3], extra=[{"Email":"pii"}]), "3"*32]])

    def test_project_binding(self):
        with patch.object(probe, "cli", return_value=[{"id": "a"*20, "status": "ACTIVE_HEALTHY"}]):
            self.assertEqual(probe.project("a"*20)["status"], "ACTIVE_HEALTHY")
            with self.assertRaises(probe.Unverified):
                probe.project("b"*20)


if __name__ == "__main__":
    unittest.main()
