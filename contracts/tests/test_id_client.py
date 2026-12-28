"""Shared display and return values at the limits of an ID client."""

from contracts.id_client import display_name, initials, safe_next


def test_the_return_page_can_be_up_to_500_characters() -> None:
    page = "/" + "a" * 499
    assert safe_next(page) == page
    assert safe_next(page + "a") == "/"


def test_a_missing_display_name_only_uses_text_from_the_name_fields() -> None:
    assert display_name({"name": " ", "given_name": 1, "family_name": " Ås "}) == "Ås"
    assert display_name({"email": "prov@example.invalid"}) == "Utan namn"
    assert display_name({"name": "A" * 79 + "  B"}) == "A" * 79


def test_initials_use_the_first_two_words_with_a_letter_or_number_at_the_start() -> None:
    assert initials("! Övning 2 Extra") == "Ö2"
    assert initials("-") == "?"
