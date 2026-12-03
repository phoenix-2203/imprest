// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IMintable {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function mint(address to, uint256 amount) external;
}

/// Test-only stand-in for Textile's reactor: takes `amountIn` from the caller, mints `amountOut` back.
contract MockReactor {
    function swap(address tokenIn, uint256 amountIn, address tokenOut, uint256 amountOut) external {
        IMintable(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        IMintable(tokenOut).mint(msg.sender, amountOut);
    }
}
