import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { changePasswordRequest, codeRequest, signInRequest } from '@divhelp/shared';
import { validate } from '../http/validate.js';
import { AwaitingCode, CurrentActor, Public, SignedIn, type Actor } from './actor.js';
import { AuthService, type SignInResult } from './auth.service.js';
import {
  cookieHeader,
  cookieOptions,
  DEVICE_COOKIE,
  DEVICE_COOKIE_DAYS,
  readCookie,
  SESSION_COOKIE,
  type HttpRequest,
  type HttpResponse,
} from './cookies.js';

@Controller('auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  async signIn(
    @Body() body: unknown,
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const deviceToken = readCookie(cookieHeader(request), DEVICE_COOKIE);
    const result = await this.auth.signIn(validate(signInRequest, body), deviceToken);
    // No session yet: the temporary password is replaced first (docs/03).
    if (result.stage === 'new_password') return { stage: result.stage };
    return setCookies(response, result);
  }

  @Post('code')
  @AwaitingCode()
  @HttpCode(200)
  async code(
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const { code } = validate(codeRequest, body);
    return setCookies(response, await this.auth.verifySignInCode(actor, code));
  }

  @Post('authenticator/start')
  @AwaitingCode()
  @HttpCode(200)
  startAuthenticator(@CurrentActor() actor: Actor) {
    return this.auth.startAuthenticatorSetup(actor);
  }

  @Post('authenticator/confirm')
  @AwaitingCode()
  @HttpCode(200)
  async confirmAuthenticator(
    @Body() body: unknown,
    @CurrentActor() actor: Actor,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const { code } = validate(codeRequest, body);
    return setCookies(response, await this.auth.confirmAuthenticatorSetup(actor, code));
  }

  @Get('me')
  @SignedIn()
  me(@CurrentActor() actor: Actor) {
    return this.auth.me(actor);
  }

  @Post('password')
  @SignedIn()
  @HttpCode(200)
  async changePassword(@Body() body: unknown, @CurrentActor() actor: Actor) {
    const input = validate(changePasswordRequest, body);
    await this.auth.changePassword(actor, input.currentPassword, input.newPassword);
    return { changed: true };
  }

  @Post('sign-out')
  @SignedIn()
  @HttpCode(200)
  async signOut(@CurrentActor() actor: Actor, @Res({ passthrough: true }) response: HttpResponse) {
    await this.auth.signOut(actor);
    response.clearCookie(SESSION_COOKIE, cookieOptions());
    return { signedOut: true };
  }
}

/** Tokens go only in httpOnly cookies, never in the response body. */
function setCookies(response: HttpResponse, result: SignInResult) {
  response.cookie(SESSION_COOKIE, result.sessionToken, cookieOptions(result.sessionMaxAgeMs));
  if (result.deviceToken !== null) {
    response.cookie(
      DEVICE_COOKIE,
      result.deviceToken,
      cookieOptions(DEVICE_COOKIE_DAYS * 24 * 60 * 60 * 1000),
    );
  }
  return { stage: result.stage, needsAuthenticatorSetup: result.needsAuthenticatorSetup };
}
