#!/usr/bin/env python3
"""Tests for ios_page_check.py: which pages it reads from the fixture
server's log, and what it makes of them.

    python3 -m unittest discover -s benchmarks/harness -p '*_test.py'
"""

import os
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ios_page_check  # noqa: E402

ENDED = "the list stopped at its end, so its swipes only bounced"


class VerdictTest(unittest.TestCase):
    def test_an_app_that_asks_for_its_second_page_passes(self):
        self.assertIsNone(ios_page_check.verdict([0, 50]))
        self.assertIsNone(ios_page_check.verdict([0, 50, 100]))

    def test_an_app_that_only_asks_for_its_first_page_fails(self):
        # The Ionic app's run (#1687). The missing page is what's wrong; the
        # bounces only follow from it.
        self.assertIn("second page", ios_page_check.verdict([0], ENDED))
        self.assertIn("second page", ios_page_check.verdict([0]))

    def test_an_app_that_asked_but_still_stood_at_the_end_fails(self):
        self.assertEqual(ios_page_check.verdict([0, 50], ENDED), ENDED)

    def test_an_app_that_never_reached_the_server_fails(self):
        self.assertIn("first page", ios_page_check.verdict([]))


class PagesAskedTest(unittest.TestCase):
    def test_reads_the_pages_the_server_itself_logs(self):
        # Against the real server, so the two agree on the log's format.
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        with tempfile.TemporaryFile("w+") as log:
            server = subprocess.Popen(
                ["node", ios_page_check.SERVER, "--port", str(port), "--log-pages"], stdout=log
            )
            try:
                for path in ["pokemon?limit=50&offset=0", "pokemon/1", "pokemon?limit=50&offset=50"]:
                    request = urllib.request.Request(f"http://127.0.0.1:{port}/api/v2/{path}")
                    self.assertEqual(fetch(request), 200)
            finally:
                server.terminate()
                server.wait()
            log.seek(0)
            self.assertEqual(ios_page_check.pages_asked(log.read()), [0, 50])


def fetch(request, tries=50):
    """The response's status, once the server, which has just been started, is up."""
    for left in reversed(range(tries)):
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                return response.status
        except OSError:
            if not left:
                raise
            time.sleep(0.1)


if __name__ == "__main__":
    unittest.main()
