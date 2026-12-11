"""The cross-talk rule, shared by the writer and the regions."""


def may_overlap(speaker_a, speaker_b) -> bool:
    """The cross-talk rule, as the app has it (alignmentTimes.js): two
    segments may share a stretch of time only when both carry a speaker and
    the speakers differ. One voice cannot overlap itself, and an unlabelled
    segment cannot be told from its neighbour."""
    a = (speaker_a or '').strip()
    b = (speaker_b or '').strip()
    return a != '' and b != '' and a != b
