"""Push sent by Clikgate: ``clikgate.push`` (SPEC section 39), sync and async.

The app's Apple push key (``.p8``), Firebase service account and test device tokens are sent in the request body only.
The SDK never writes them to a log line or to an error message of its own, and the API never returns a key.
"""

from __future__ import annotations

from typing import Any, Dict, Final, Mapping, Optional, Union, cast

from ._core import AsyncCore, Core
from ._errors import local_error
from ._http import ApiRequest, RequestOptions, encode_path_segment, require_id
from ._models import PushCredential, PushCredentialList, PushSendingSettings, PushSendingStatus, PushTestResult

__all__ = ["AsyncPush", "Push", "PushProvider", "ServiceAccountJson"]

#: The Firebase service account file: its text (``str``) or the parsed file (a ``dict``), sent as given.
ServiceAccountJson = Union[str, Mapping[str, Any]]


class PushProvider:
    """The push providers (plain strings, so a value added later works too)."""

    #: Apple Push Notification service.
    APNS: Final = "apns"
    #: Firebase Cloud Messaging.
    FCM: Final = "fcm"


def _app_path(app_id: str, suffix: str) -> str:
    return f"/v1/apps/{encode_path_segment(require_id(app_id, 'app_id'))}{suffix}"


def _text(value: Any, param: str) -> str:
    # The message names the param only: keys and device tokens never go into an error message
    if not isinstance(value, str) or not value:
        raise local_error("invalid_argument", f"{param} must be a non-empty string.", param)
    return value


def _update_sending(app_id: str, clikgate_sends: Any) -> ApiRequest:
    path = _app_path(app_id, "/sdk-settings")
    if clikgate_sends is None:
        raise local_error("invalid_argument", "Give at least one push sending setting.", "settings")
    if not isinstance(clikgate_sends, bool):
        raise local_error("invalid_argument", "clikgate_sends must be True or False.", "clikgate_sends")
    return ApiRequest("PATCH", path, body={"push_sending": {"clikgate_sends": clikgate_sends}})


def _stored_sending(data: Any) -> PushSendingSettings:
    settings = data.get("sdk_settings") if isinstance(data, dict) else None
    sending = settings.get("push_sending") if isinstance(settings, dict) else None
    return cast(PushSendingSettings, sending if isinstance(sending, dict) else {})


def _set_apns(app_id: str, key_id: Any, team_id: Any, topic: Any, p8: Any, environment: Optional[str]) -> ApiRequest:
    path = _app_path(app_id, "/push-credentials/apns")
    body: Dict[str, Any] = {
        "key_id": _text(key_id, "key_id"),
        "team_id": _text(team_id, "team_id"),
        "topic": _text(topic, "topic"),
        "p8": _text(p8, "p8"),
    }
    if environment is not None:
        body["environment"] = environment
    return ApiRequest("PUT", path, body=body)


def _set_fcm(app_id: str, project_id: Any, service_account_json: Any) -> ApiRequest:
    path = _app_path(app_id, "/push-credentials/fcm")
    project = _text(project_id, "project_id")
    if isinstance(service_account_json, Mapping):
        if not service_account_json:
            raise local_error("invalid_argument", "service_account_json must not be empty.", "service_account_json")
        account: Any = dict(service_account_json)
    else:
        account = _text(service_account_json, "service_account_json")
    return ApiRequest("PUT", path, body={"project_id": project, "service_account_json": account})


def _delete(app_id: str, provider: Any) -> ApiRequest:
    app = _app_path(app_id, "/push-credentials")
    return ApiRequest("DELETE", f"{app}/{encode_path_segment(_text(provider, 'provider'))}")


def _test(app_id: str, provider: Any, token: Any, validate_only: Optional[bool]) -> ApiRequest:
    path = _app_path(app_id, "/push-credentials/test")
    body: Dict[str, Any] = {"provider": _text(provider, "provider"), "token": _text(token, "token")}
    if validate_only is not None:
        body["validate_only"] = validate_only
    return ApiRequest("POST", path, body=body)


class Push:
    """Push sent by Clikgate: the sending switch and status, the app's push keys and test sends.

    The keys you upload serve both flow push messages (``update_sending``) and Clikgate's uninstall checks
    (``installations.update_uninstall_tracking(..., clikgate_push=...)``). Reads need ``apps:read``; changes need
    ``apps:manage``. ``PushProvider.APNS`` and ``PushProvider.FCM`` name the providers.
    """

    def __init__(self, core: Core) -> None:
        self._core = core

    def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return self._core.requester.request(req.with_options(options))[1]

    def get_sending_status(self, app_id: str, *, request_options: Optional[RequestOptions] = None) -> PushSendingStatus:
        """The app's push sending status: both switches, the stored keys, devices with a token and the last 7 days.

        Example::

            status = clikgate.push.get_sending_status(app_id)
            print(status["clikgate_sends"], status["can_turn_on"], status["last_7_days"]["delivered"])
        """
        req = ApiRequest("GET", _app_path(app_id, "/push-sending"))
        return cast(PushSendingStatus, self._send(req, request_options))

    def update_sending(
        self, app_id: str, *, clikgate_sends: Optional[bool] = None, request_options: Optional[RequestOptions] = None
    ) -> PushSendingSettings:
        """Let Clikgate send the app's flow push messages, or stop it. Only the settings you give change. Turning it on
        needs a stored key that isn't marked invalid (else ``push_credentials_missing``). Returns the stored settings.

        Example::

            clikgate.push.update_sending(app_id, clikgate_sends=True)
        """
        return _stored_sending(self._send(_update_sending(app_id, clikgate_sends), request_options))

    def set_apns_credentials(
        self,
        app_id: str,
        *,
        key_id: str,
        team_id: str,
        topic: str,
        p8: str,
        environment: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushCredential:
        """Upload the app's Apple push key (it replaces the stored one). ``key_id`` and ``team_id`` are Apple's
        10-character IDs, ``topic`` the app's bundle ID, ``p8`` the key file's text; ``environment`` is ``production``
        or ``sandbox`` (unset: ``production`` for live keys, ``sandbox`` for test keys). The key is never returned.

        Example::

            clikgate.push.set_apns_credentials(app_id, key_id=key_id, team_id=team_id, topic="com.shop.app", p8=p8)
        """
        req = _set_apns(app_id, key_id, team_id, topic, p8, environment)
        return cast(PushCredential, self._send(req, request_options))

    def set_fcm_credentials(
        self,
        app_id: str,
        *,
        project_id: str,
        service_account_json: ServiceAccountJson,
        request_options: Optional[RequestOptions] = None,
    ) -> PushCredential:
        """Upload the app's Firebase service account (it replaces the stored one): the file's text or the parsed file,
        sent as given. The service account is never returned.

        Example::

            clikgate.push.set_fcm_credentials(app_id, project_id="shop-prod", service_account_json=Path("sa.json").read_text())
        """
        req = _set_fcm(app_id, project_id, service_account_json)
        return cast(PushCredential, self._send(req, request_options))

    def list_credentials(self, app_id: str, *, request_options: Optional[RequestOptions] = None) -> PushCredentialList:
        """The app's stored push keys: which key and whether it works, never the key.

        Example::

            for credential in clikgate.push.list_credentials(app_id)["data"]:
                print(credential["provider"], credential["status"], credential["last_error"])
        """
        req = ApiRequest("GET", _app_path(app_id, "/push-credentials"))
        return cast(PushCredentialList, self._send(req, request_options))

    def delete_credentials(self, app_id: str, provider: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete one provider's stored key (``apns`` or ``fcm``).

        Example::

            clikgate.push.delete_credentials(app_id, PushProvider.FCM)
        """
        self._send(_delete(app_id, provider), request_options)

    def test_credentials(
        self,
        app_id: str,
        *,
        provider: str,
        token: str,
        validate_only: Optional[bool] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushTestResult:
        """Send one silent check push with the stored key to ``token``, a device push token of your own test device,
        and get Apple's or Firebase's answer. ``validate_only`` (Firebase only) checks the push without delivering it.

        Example::

            result = clikgate.push.test_credentials(app_id, provider="fcm", token=test_device_token)
            print(result["result"], result["provider_reason"])   # accepted, unregistered, bad_token, auth_error, …
        """
        req = _test(app_id, provider, token, validate_only)
        return cast(PushTestResult, self._send(req, request_options))


class AsyncPush:
    """Push sent by Clikgate (async). See :class:`Push`."""

    def __init__(self, core: AsyncCore) -> None:
        self._core = core

    async def _send(self, req: ApiRequest, options: Optional[RequestOptions]) -> Any:
        return (await self._core.requester.request(req.with_options(options)))[1]

    async def get_sending_status(self, app_id: str, *, request_options: Optional[RequestOptions] = None) -> PushSendingStatus:
        """The app's push sending status. See :meth:`Push.get_sending_status`."""
        req = ApiRequest("GET", _app_path(app_id, "/push-sending"))
        return cast(PushSendingStatus, await self._send(req, request_options))

    async def update_sending(
        self, app_id: str, *, clikgate_sends: Optional[bool] = None, request_options: Optional[RequestOptions] = None
    ) -> PushSendingSettings:
        """Let Clikgate send the app's flow push messages, or stop it. See :meth:`Push.update_sending`.

        Example::

            await clikgate.push.update_sending(app_id, clikgate_sends=True)
        """
        return _stored_sending(await self._send(_update_sending(app_id, clikgate_sends), request_options))

    async def set_apns_credentials(
        self,
        app_id: str,
        *,
        key_id: str,
        team_id: str,
        topic: str,
        p8: str,
        environment: Optional[str] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushCredential:
        """Upload the app's Apple push key. See :meth:`Push.set_apns_credentials`."""
        req = _set_apns(app_id, key_id, team_id, topic, p8, environment)
        return cast(PushCredential, await self._send(req, request_options))

    async def set_fcm_credentials(
        self,
        app_id: str,
        *,
        project_id: str,
        service_account_json: ServiceAccountJson,
        request_options: Optional[RequestOptions] = None,
    ) -> PushCredential:
        """Upload the app's Firebase service account. See :meth:`Push.set_fcm_credentials`."""
        req = _set_fcm(app_id, project_id, service_account_json)
        return cast(PushCredential, await self._send(req, request_options))

    async def list_credentials(self, app_id: str, *, request_options: Optional[RequestOptions] = None) -> PushCredentialList:
        """The app's stored push keys. See :meth:`Push.list_credentials`."""
        req = ApiRequest("GET", _app_path(app_id, "/push-credentials"))
        return cast(PushCredentialList, await self._send(req, request_options))

    async def delete_credentials(self, app_id: str, provider: str, *, request_options: Optional[RequestOptions] = None) -> None:
        """Delete one provider's stored key. See :meth:`Push.delete_credentials`."""
        await self._send(_delete(app_id, provider), request_options)

    async def test_credentials(
        self,
        app_id: str,
        *,
        provider: str,
        token: str,
        validate_only: Optional[bool] = None,
        request_options: Optional[RequestOptions] = None,
    ) -> PushTestResult:
        """Send one silent check push to your own test device. See :meth:`Push.test_credentials`."""
        req = _test(app_id, provider, token, validate_only)
        return cast(PushTestResult, await self._send(req, request_options))
