import re

from agenttrail import redact, redact_string


def test_masks_secret_keys_emails_cards_and_ibans_keeps_the_rest():
    out = redact({
        "password": "hunter2",
        "apiKey": "sk-1",
        "nested": {"Authorization": "Bearer x", "list": ["pay 4242 4242 4242 4242", "order 1234 5678 9012 3456"]},
        "iban": "PK36SCBL0000001123456702",
        "text": "send to GB82WEST12345698765432 now",
        "amount": 10,
    })
    assert out["password"] == "[redacted]"
    assert out["apiKey"] == "[redacted]"
    assert out["nested"]["Authorization"] == "[redacted]"
    assert out["nested"]["list"][0] == "pay [card]"
    assert out["nested"]["list"][1] == "order 1234 5678 9012 3456"  # fails the Luhn check, not a card
    assert out["iban"] == "[iban]"
    assert out["text"] == "send to [iban] now"
    assert out["amount"] == 10


def test_extra_keys_and_plain_values():
    out = redact({"customerRef": "c-9", "ok": True, "n": None, "f": 1.5}, [re.compile("customer")])
    assert out == {"customerRef": "[redacted]", "ok": True, "n": None, "f": 1.5}
    assert redact({"memberNo": "1"}, ["MEMBER"]) == {"memberNo": "[redacted]"}


def test_masks_whatever_is_nested_too_deep():
    deep: dict = {"v": "x"}
    for _ in range(20):
        deep = {"x": deep}
    out = redact(deep)
    for _ in range(13):
        out = out["x"]
    assert out == "[redacted]"


def test_redact_string():
    assert redact_string("mail ali@example.com, card 4111-1111-1111-1111") == "mail [email], card [card]"
    assert redact_string("card 4111 1111 1111 1111 declined") == "card [card] declined"


def test_secret_values_are_found_for_masking_error_text():
    from agenttrail.redact import mask_values, secret_values

    values = secret_values({"pin": "98x7-secret", "nested": [{"apiKey": 12345}], "name": "ali"}, ["name"])
    assert sorted(values) == ["12345", "98x7-secret", "ali"]
    text = "input_value='98x7-secret' for 12345"
    assert mask_values(text, values) == "input_value='[redacted]' for [redacted]"
