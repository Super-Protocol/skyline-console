"""The publication fence's pagination: one collection, never another host."""
import unittest
from unittest import mock

import context  # noqa: F401  (import side effect: bundled module search path)

import publication_guard as guard
from publication_guard import PublicationError

RELEASES = 'https://api.github.com/repos/Super-Protocol/skyline-console/releases?per_page=100'
# The exact next link api.github.com returns for that collection today.
NUMERIC = 'https://api.github.com/repositories/1450277125/releases?per_page=100&page=2'
TAGS = 'https://ghcr.io/v2/super-protocol/skyline-console/tags/list?n=100'


class Headers(dict):
    def get(self, key, default=None):
        return dict.get(self, key, default)


class SameEndpoint(unittest.TestCase):
    def test_github_names_the_same_collection_by_repository_id(self):
        self.assertTrue(guard.same_endpoint(RELEASES, NUMERIC))

    def test_the_named_form_is_still_accepted(self):
        self.assertTrue(guard.same_endpoint(
            RELEASES, 'https://api.github.com/repos/Super-Protocol/skyline-console/releases?page=2'))

    def test_a_different_resource_under_the_numeric_form_is_refused(self):
        for path in ('/repositories/1450277125/tags', '/repositories/1450277125/releases/1',
                     '/repositories/1450277125/git/refs', '/repositories/notanid/releases'):
            with self.subTest(path=path):
                self.assertFalse(guard.same_endpoint(RELEASES, 'https://api.github.com' + path))

    def test_another_host_or_scheme_is_refused(self):
        for following in ('https://evil.example/repositories/1/releases',
                          'http://api.github.com/repositories/1/releases',
                          'https://api.github.com.evil.example/repositories/1/releases'):
            with self.subTest(following=following):
                self.assertFalse(guard.same_endpoint(RELEASES, following))

    def test_credentials_are_never_carried_into_a_next_link(self):
        self.assertFalse(guard.same_endpoint(
            RELEASES, 'https://user:secret@api.github.com/repositories/1450277125/releases?page=2'))

    def test_the_registry_keeps_its_own_path(self):
        self.assertTrue(guard.same_endpoint(TAGS, TAGS + '&last=9.0.0-sp1'))
        # The numeric rewrite is a GitHub API convention and nothing else.
        self.assertFalse(guard.same_endpoint(TAGS, 'https://ghcr.io/repositories/1/tags/list?n=100'))


class Paginated(unittest.TestCase):
    def pages(self, sequence):
        """sequence: [(expected_url, body, link_header), ...]"""
        calls = []

        def request(method, url, *, token=None, data=None):
            self.assertEqual(method, 'GET')
            expected, body, link = sequence[len(calls)]
            self.assertEqual(url, expected)
            calls.append(url)
            return body, Headers(Link=link) if link else Headers()
        return request, calls

    def test_a_second_page_is_followed_through_the_numeric_next_link(self):
        request, calls = self.pages([
            (RELEASES, [{'tag_name': 'a'}], '<' + NUMERIC + '>; rel="next", <' + NUMERIC + '>; rel="last"'),
            (NUMERIC, [{'tag_name': 'b'}], ''),
        ])
        with mock.patch.object(guard, 'request', request):
            bodies = list(guard.paginated(RELEASES, token='t'))
        self.assertEqual(bodies, [[{'tag_name': 'a'}], [{'tag_name': 'b'}]])
        self.assertEqual(calls, [RELEASES, NUMERIC])

    def test_a_single_page_without_a_link_header_ends_cleanly(self):
        request, _ = self.pages([(RELEASES, [], '')])
        with mock.patch.object(guard, 'request', request):
            self.assertEqual(list(guard.paginated(RELEASES)), [[]])

    def test_a_next_link_to_another_host_stops_publication(self):
        request, _ = self.pages([
            (RELEASES, [], '<https://evil.example/repositories/1/releases>; rel="next"')])
        with mock.patch.object(guard, 'request', request):
            with self.assertRaises(PublicationError):
                list(guard.paginated(RELEASES, token='t'))

    def test_a_next_link_to_another_resource_stops_publication(self):
        request, _ = self.pages([
            (RELEASES, [], '<https://api.github.com/repositories/1450277125/git/refs>; rel="next"')])
        with mock.patch.object(guard, 'request', request):
            with self.assertRaises(PublicationError):
                list(guard.paginated(RELEASES, token='t'))

    def test_a_cycle_stops_publication(self):
        request, _ = self.pages([
            (RELEASES, [], '<' + NUMERIC + '>; rel="next"'),
            (NUMERIC, [], '<' + NUMERIC + '>; rel="next"'),
        ])
        with mock.patch.object(guard, 'request', request):
            with self.assertRaises(PublicationError):
                list(guard.paginated(RELEASES, token='t'))

    def test_an_unrecognized_or_ambiguous_link_header_stops_publication(self):
        for link in ('garbage', '<' + NUMERIC + '>; rel="next", <' + NUMERIC + '&x=1>; rel="next"'):
            with self.subTest(link=link):
                request, _ = self.pages([(RELEASES, [], link)])
                with mock.patch.object(guard, 'request', request):
                    with self.assertRaises(PublicationError):
                        list(guard.paginated(RELEASES, token='t'))

    def test_a_relative_registry_next_link_is_resolved_against_the_registry(self):
        following = '/v2/super-protocol/skyline-console/tags/list?last=9.0.0-sp1&n=100'
        request, calls = self.pages([
            (TAGS, {'tags': ['a']}, '<' + following + '>; rel="next"'),
            ('https://ghcr.io' + following, {'tags': ['b']}, ''),
        ])
        with mock.patch.object(guard, 'request', request):
            list(guard.paginated(TAGS, token='t'))
        self.assertEqual(calls[1], 'https://ghcr.io' + following)


if __name__ == '__main__':
    unittest.main()
