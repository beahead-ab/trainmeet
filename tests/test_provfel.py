"""The short Actions message must not copy fixture, assertion or parameter values."""

from pathlib import Path

import pytest

from deploy.provfel import report


def test_failed_names_only(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    xml = tmp_path / "pytest.xml"
    xml.write_text(
        """
        <testsuites><testsuite>
          <testcase classname="hub.tests.test_version" name="test_ok"/>
          <testcase classname="hub.tests.test_version" name="test_annan"><skipped/></testcase>
          <testcase classname="hub.tests.test_version" name="test_fil[privat]">
              <failure message="privat">privat</failure><system-out>privat</system-out>
          </testcase>
          <testcase classname="hub.tests.test_version" name="test_fil[andra]"><failure/></testcase>
          <testcase classname="tests.test_map.TestMap" name="test_ö"><error/></testcase>
          <testcase classname="" name="test_samling"><error/><error/></testcase>
        </testsuite></testsuites>"""
    )
    report(xml)
    assert capsys.readouterr().out.splitlines() == [
        "::error title=Pythonprov::hub.tests.test_version.test_fil",
        "::error title=Pythonprov::tests.test_map.TestMap.test_ö",
        "::error title=Pythonprov::test_samling",
    ]


@pytest.mark.parametrize(
    "text",
    [
        None,
        "<testsuites>",
        "<testsuite><testcase/></testsuite>",
        '<testsuite><testcase name="test_x%0A::error::privat"><error/></testcase></testsuite>',
        '<testsuite><testcase classname="/user" name="test_y"><failure/></testcase></testsuite>',
    ],
)
def test_missing_or_unusable_report(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], text: str | None
) -> None:
    xml = tmp_path / "pytest.xml"
    if text is not None:
        xml.write_text(text)
    report(xml)
    assert capsys.readouterr().out == "::error title=Pythonprov::Se steget Testerna i loggen.\n"


def test_many_failures(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    xml = tmp_path / "pytest.xml"
    cases = "".join(f'<testcase name="test_{i}"><failure/></testcase>' for i in range(12))
    xml.write_text(f"<testsuite>{cases}</testsuite>")
    report(xml)
    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 10
    assert lines[-1] == "::error title=Pythonprov::Ytterligare 3 prov i loggen."
