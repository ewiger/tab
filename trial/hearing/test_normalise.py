import unittest

from normalise import compare, normalise, term_counts


class Tests(unittest.TestCase):
    def same(self, a, b):
        self.assertEqual(normalise(a), normalise(b))

    def test_same(self):
        self.same("Open settings.rs.", "open settings dot RS")
        self.same("feature/voice-settings", "feature slash voice minus settings")
        self.same("return 409", "return four oh nine")
        self.same("return 409", "return four hundred and nine")
        self.same("TAB-0012", "tab zero zero one two")
        self.same("TAB-0012", "tab twelve")
        self.same("priority two", "Priority 2.")
        self.same("twenty five", "25")
        self.same("Um, don’t push it", "do not push it")
        self.same("the recogniser", "the recognizer")
        self.same("Oh, I see one", "oh i see 1")

    def test_wrong_words(self):
        self.assertEqual(compare("a b c d", "a x c"), (2, 4))
        self.assertEqual(compare("the worktree is", "the work tree is"), (0, 3))
        self.assertEqual(compare("stop", ""), (1, 1))

    def test_terms(self):
        terms = ["TabHub", "Tab", "row level security", "Claude Code"]
        self.assertEqual(term_counts("TabHub and Tab", "tabhub and tab", terms), (0, 2, 0))
        self.assertEqual(term_counts("TabHub is on", "tab hub is on", terms), (1, 1, 0))
        self.assertEqual(term_counts("row level security", "row-level security", terms), (0, 1, 0))
        self.assertEqual(term_counts("Claude Code", "cloud code", terms), (1, 1, 0))
        self.assertEqual(term_counts("a tap", "a Tab", terms), (0, 0, 1))


if __name__ == "__main__":
    unittest.main()
