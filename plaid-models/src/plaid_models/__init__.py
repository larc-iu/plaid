"""Models trained on a Plaid IGT project's own analyses, offered back to it
as services. See :mod:`plaid_models.cli` for the commands.

A model trains on, and is scored on, values a person entered or verified.
Verified includes machine values a person confirmed, a trained model's own
among them, so a held-out score can count a confirmed proposal of the
model as gold: the owner chose this rule knowing it.
"""
